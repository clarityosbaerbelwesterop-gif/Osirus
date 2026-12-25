import "server-only";
import { displayBotName } from "@/lib/agents/bot-name";
import { listAgents } from "@/lib/agents/store";
import { quotaMessageDe } from "@/lib/billing/quota";
import { mayWork } from "@/lib/byok/carry-on";
import { modelAccessFor } from "@/lib/gateway/access";
import { botAnswer } from "@/lib/gateway/answer";
import { listApprovals } from "@/lib/product/approvals";
import { publicSiteUrl } from "@/app/site-url";
import { codeTools } from "./code-tools";
import type { McpTool, ToolResult } from "./protocol";
import type { TokenOwner } from "./tokens";

// The tools Osirus offers its person's MCP clients (Claude Code, Cursor,
// …). They act as that person in one workspace and spend their quota.
// Approvals can be read, never decided: a person decides in Osirus itself,
// so an agent cannot approve its own action.

const MESSAGE = {
  type: "string" as const,
  description:
    "Die Frage oder Aufgabe, so wie du sie in Osirus schreiben würdest.",
  minLength: 1,
  maxLength: 20_000,
};

const ANSWER_ERROR: Record<string, string> = {
  quota_exhausted: "Dein Osirus-Kontingent ist gerade aufgebraucht.",
  no_model:
    "Gerade ist kein passendes Modell erreichbar. Bitte gleich noch einmal versuchen.",
};

async function quotaRefusal(owner: TokenOwner): Promise<ToolResult | null> {
  const access = await modelAccessFor({
    userId: owner.identity.userId,
    email: owner.email,
    emailVerified: true,
  });
  if (access.quota && !(await mayWork(owner.identity, access)))
    return { text: quotaMessageDe(access.quota), isError: true };
  return null;
}

function answered(
  result: { text: string; modelName: string } | { error: string },
): ToolResult {
  if ("error" in result)
    return {
      text:
        ANSWER_ERROR[result.error] ??
        "Osirus konnte gerade nicht antworten. Bitte gleich noch einmal versuchen.",
      isError: true,
    };
  return { text: result.text };
}

function role(prompt: string | null) {
  const first = (prompt ?? "").split("\n").find((line) => line.trim()) ?? "";
  const text = first.trim();
  return text.length > 140 ? `${text.slice(0, 140)} …` : text;
}

export function osirusTools(owner: TokenOwner): McpTool[] {
  const { identity } = owner;
  const user = { email: owner.email, emailVerified: true };
  const site = publicSiteUrl().origin;
  return [
    {
      name: "ask_osirus",
      title: "Osirus fragen",
      description:
        "Stellt Osirus (Agents) eine Frage. Osirus wählt das passende Modell selbst; die Antwort zählt gegen dein Osirus-Kontingent.",
      inputSchema: {
        type: "object",
        properties: { message: MESSAGE },
        required: ["message"],
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      run: async (args) => {
        const refused = await quotaRefusal(owner);
        if (refused) return refused;
        return answered(
          await botAnswer({
            identity,
            user,
            bot: null,
            content: String(args.message),
            surface: "mcp",
          }),
        );
      },
    },
    {
      name: "list_bots",
      title: "Bots auflisten",
      description:
        "Die Bots in deinem Osirus-Arbeitsbereich mit ihrer Rolle, zum Beispiel um einen für ask_bot auszuwählen.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      run: async () => {
        const bots = await listAgents(identity);
        if (!bots.length)
          return {
            text: `Noch keine Bots. Lege einen an unter ${site}/app/agents.`,
          };
        return {
          text: bots
            .map((bot) => {
              const what = role(bot.system_prompt);
              const shown = displayBotName(bot.name);
              const id = shown === bot.name ? "" : ` [${bot.id}]`;
              return `- ${shown}${id}${what ? `: ${what}` : ""}`;
            })
            .join("\n"),
        };
      },
    },
    {
      name: "ask_bot",
      title: "Einen Bot fragen",
      description:
        "Stellt einem deiner Osirus-Bots (nach Name) eine Frage; er antwortet in seiner Rolle. Zählt gegen dein Osirus-Kontingent.",
      inputSchema: {
        type: "object",
        properties: {
          bot: {
            type: "string",
            description: "Der Name des Bots, wie list_bots ihn zeigt.",
            minLength: 1,
            maxLength: 80,
          },
          message: MESSAGE,
        },
        required: ["bot", "message"],
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      run: async (args) => {
        const wanted = String(args.bot).trim().toLowerCase();
        const bots = await listAgents(identity);
        const bot =
          bots.find((candidate) => candidate.name.toLowerCase() === wanted) ??
          bots.find(
            (candidate) =>
              displayBotName(candidate.name).toLowerCase() === wanted,
          ) ??
          bots.find((candidate) => candidate.id === String(args.bot).trim());
        if (!bot)
          return {
            text: bots.length
              ? `Einen Bot „${String(args.bot)}“ gibt es nicht. Vorhanden: ${bots.map((candidate) => displayBotName(candidate.name)).join(", ")}.`
              : "In diesem Arbeitsbereich gibt es noch keine Bots.",
            isError: true,
          };
        const refused = await quotaRefusal(owner);
        if (refused) return refused;
        return answered(
          await botAnswer({
            identity,
            user,
            bot: {
              id: bot.id,
              name: displayBotName(bot.name),
              system_prompt: bot.system_prompt,
            },
            content: String(args.message),
            surface: "mcp",
          }),
        );
      },
    },
    {
      name: "list_approvals",
      title: "Offene Freigaben anzeigen",
      description:
        "Was in Osirus auf deine Freigabe wartet. Entschieden wird nur in Osirus selbst, nie über diesen Server.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      run: async () => {
        const rows = await listApprovals(identity, "pending", 20);
        if (!rows.length) return { text: "Nichts wartet auf deine Freigabe." };
        const lines = rows.map((row) => {
          const action = String(row.action ?? "Aktion");
          const risk = row.risk ? ` [${String(row.risk)}]` : "";
          const what = row.objective ? ` — ${String(row.objective)}` : "";
          return `- ${action}${risk}${what}`;
        });
        return {
          text: `${lines.join("\n")}\n\nFreigeben oder ablehnen: ${site}/app/approvals`,
        };
      },
    },
    {
      name: "get_quota",
      title: "Kontingent anzeigen",
      description:
        "Wie viel von deinem 5-Stunden- und Wochenkontingent in Osirus noch frei ist.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      run: async () => {
        const access = await modelAccessFor({
          userId: identity.userId,
          email: owner.email,
          emailVerified: true,
        });
        if (!access.quota)
          return { text: "Für dich gilt in Osirus kein Kontingent." };
        const lines = access.quota.windows.map((window) => {
          const free =
            window.budgetUsd > 0
              ? Math.max(
                  0,
                  Math.round((window.remainingUsd / window.budgetUsd) * 100),
                )
              : 0;
          const name =
            window.window === "fiveHour"
              ? "5-Stunden-Kontingent"
              : "Wochenkontingent";
          return `- ${name}: ${free} % frei`;
        });
        return {
          text: `Plan: ${access.quota.plan}\n${lines.join("\n")}${
            access.quota.allowed ? "" : `\n\n${quotaMessageDe(access.quota)}`
          }`,
        };
      },
    },
    ...codeTools(owner),
  ];
}
