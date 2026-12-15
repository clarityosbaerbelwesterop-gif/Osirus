import "server-only";
import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { publicSiteUrl } from "@/app/site-url";
import { modelAccessFor, modelAllowed } from "@/lib/gateway/access";
import { listGatewayModels } from "@/lib/gateway/models";
import { parseEffort } from "@/lib/product/surfaces";
import { activityLabel } from "@/lib/ui/labels";
import { shownToPerson } from "@/lib/ui/run-view";
import type { McpTool } from "./protocol";
import type { TokenOwner } from "./tokens";

// Code from an MCP client (owner's request 2026-12-06: Code works through a
// task on its own; a person's Claude Code or Cursor can hand it one). The
// task starts with every check the browser's start makes
// (runtime/start.ts) and runs on the server, autonomously by default: no
// questions inside its own sandbox, the result delivered as a pull request
// on a new branch, never onto main. Approvals are still never decided
// here; a task that is not autonomous waits for its person in Osirus.

const GITHUB =
  /^(?:https:\/\/github\.com\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

/** "owner/name" or a GitHub URL as the URL Code stores; null when neither. */
export function githubRepositoryUrl(value: string): string | null {
  const match = GITHUB.exec(value.trim());
  if (!match) return null;
  return `https://github.com/${match[1]}/${match[2]}`;
}

/** The listed model a name means ("Kimi K3.1 Pro", "kimi"), within the plan. */
export function matchModelName<T extends { name: string; ref: string }>(
  models: readonly T[],
  wanted: string,
): T | null {
  const query = wanted.trim().toLowerCase();
  if (!query) return null;
  const exact = models.find(
    (model) =>
      model.name.toLowerCase() === query || model.ref.toLowerCase() === query,
  );
  if (exact) return exact;
  const words = query.split(/\s+/).filter(Boolean);
  return (
    models.find((model) => {
      const haystack = `${model.name} ${model.ref}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    }) ?? null
  );
}

const STATUS_DE: Record<string, string> = {
  created: "angelegt",
  planning: "plant",
  queued: "wartet auf einen Platz",
  running: "arbeitet",
  verifying: "prüft",
  repairing: "bessert nach",
  waiting_for_approval: "wartet auf deine Freigabe (in Osirus)",
  blocked: "wartet",
  cancelling: "wird gestoppt",
  cancelled: "gestoppt",
  completed: "fertig",
  failed: "nicht abgeschlossen",
};

export function codeTools(owner: TokenOwner): McpTool[] {
  const { identity } = owner;
  const site = publicSiteUrl().origin;
  return [
    {
      name: "start_code_task",
      title: "Code-Aufgabe starten",
      description:
        "Startet eine Aufgabe für Osirus Code in einem deiner freigegebenen GitHub-Repositories. Autonom (Standard): arbeitet ohne Rückfragen in seiner Sandbox und liefert am Ende einen Pull Request auf einem neuen Branch, nie direkt auf main. Läuft auf dem Server weiter; Stand mit get_code_task.",
      inputSchema: {
        type: "object",
        properties: {
          repository: {
            type: "string",
            description: "owner/name oder die GitHub-URL des Repositories.",
            minLength: 3,
            maxLength: 300,
          },
          branch: {
            type: "string",
            description: "Branch, auf dem gearbeitet wird (Standard: main).",
            minLength: 1,
            maxLength: 100,
          },
          task: {
            type: "string",
            description:
              "Die Aufgabe, so wie du sie in Osirus schreiben würdest.",
            minLength: 1,
            maxLength: 20_000,
          },
          model: {
            type: "string",
            description:
              "Optional: Modellname, zum Beispiel „Kimi K3.1 Pro“. Ohne Angabe wählt Osirus das stärkste Coding-Modell deines Plans.",
            maxLength: 120,
          },
          effort: {
            type: "string",
            enum: ["leicht", "mittel", "hoch", "super", "ultra"],
            description: "Optional: Aufwand. Autonom mindestens „hoch“.",
          },
          autonomous: {
            type: "boolean",
            description:
              "Standard true. false: jede Änderung wartet auf deine Freigabe in Osirus.",
          },
        },
        required: ["repository", "task"],
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
      run: async (args) => {
        const repository = githubRepositoryUrl(String(args.repository ?? ""));
        if (!repository)
          return {
            text: "Das Repository bitte als owner/name oder GitHub-URL angeben.",
            isError: true,
          };
        const branch = String(args.branch ?? "").trim() || "main";
        const task = String(args.task ?? "").trim();
        const autonomous = args.autonomous !== false;
        const effort = parseEffort(args.effort);
        let model: string | undefined;
        if (typeof args.model === "string" && args.model.trim()) {
          const access = await modelAccessFor({
            userId: identity.userId,
            email: owner.email,
            emailVerified: true,
          });
          const listing = await listGatewayModels().catch(() => null);
          const allowed = (listing?.models ?? []).filter((item) =>
            modelAllowed(item, access),
          );
          const match = matchModelName(allowed, args.model);
          if (!match)
            return {
              text: `„${args.model}“ ist in deinem Plan gerade nicht verfügbar. Ohne Angabe wählt Osirus das stärkste Coding-Modell deines Plans.`,
              isError: true,
            };
          model = match.ref;
        }
        const { startProductRun } = await import("@/lib/runtime/start");
        const objective = [task, repository, branch].join("\n");
        const started = await startProductRun({
          identity,
          user: { email: owner.email, emailVerified: true },
          data: {
            objective,
            requestId: randomUUID(),
            regenerate: false,
            surface: "coding",
            mode: "coding",
            coding: {
              repository,
              branch,
              ...(effort ? { effort, effortChosen: true } : {}),
              permission: autonomous ? "autonomous" : "ask",
              ...(model ? { model } : {}),
            },
          },
        });
        if (!started.ok) {
          const message =
            typeof started.body.message === "string"
              ? started.body.message
              : `Code konnte nicht starten (${String(started.body.error ?? started.status)}).`;
          return { text: message, isError: true };
        }
        // Driven on the server, like a run whose browser went away: this
        // request's slice first, then the scheduler while there is work.
        after(async () => {
          const { executeRuntimeRun } = await import("@/lib/runtime/executor");
          await executeRuntimeRun({
            identity,
            runId: started.runId,
            sessionId: started.sessionId,
            objective,
            capabilities: started.capabilities,
            emit: () => undefined,
            correlationId: started.runId,
            attachments: [],
            mode: "coding",
            pinnedModel: started.pinnedModel,
            modelAuto: started.modelAuto,
            codeMode: started.codeMode,
          }).catch(() => undefined);
          const { continueInBackground } =
            await import("@/lib/runtime/background-kick");
          await continueInBackground({
            userId: identity.userId,
            runId: started.runId,
          });
        });
        return {
          text: [
            `Gestartet: ${repository} (Branch ${branch})${autonomous ? ", autonom" : ""}.`,
            `Lauf: ${started.runId}`,
            `Stand: get_code_task mit run_id ${started.runId}`,
            `In Osirus: ${site}/app/coding?session=${started.sessionId}`,
          ].join("\n"),
        };
      },
    },
    {
      name: "get_code_task",
      title: "Stand einer Code-Aufgabe",
      description:
        "Status, letzte Schritte, offene Freigaben und das Ergebnis einer Code-Aufgabe.",
      inputSchema: {
        type: "object",
        properties: {
          run_id: {
            type: "string",
            description: "Die Lauf-ID, die start_code_task genannt hat.",
            minLength: 36,
            maxLength: 36,
          },
        },
        required: ["run_id"],
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      run: async (args) => {
        const runId = String(args.run_id ?? "");
        if (!/^[0-9a-f-]{36}$/i.test(runId))
          return { text: "Ungültige run_id.", isError: true };
        const { RuntimeRepository } = await import("@/lib/runtime/repository");
        const snapshot = await new RuntimeRepository(identity.userId)
          .getSnapshot(runId)
          .catch(() => null);
        // Row-level security: another person's run is simply not found.
        if (!snapshot)
          return { text: "Diesen Lauf gibt es nicht.", isError: true };
        return { text: describeCodeTask(snapshot, site) };
      },
    },
  ];
}

type Snapshot = Awaited<
  ReturnType<
    InstanceType<
      typeof import("@/lib/runtime/repository").RuntimeRepository
    >["getSnapshot"]
  >
>;

/** The snapshot in a few lines for an MCP client (pure). */
export function describeCodeTask(snapshot: Snapshot, site: string): string {
  const run = snapshot.run;
  const status = STATUS_DE[run.status] ?? run.status;
  const steps = snapshot.events
    .filter((event) => shownToPerson(event) && event.summary)
    .slice(-8)
    .map((event) => `- ${activityLabel(event.summary)}`);
  const open = snapshot.approvals.filter(
    (row) => String(row.status ?? "") === "pending",
  ).length;
  const output = JSON.stringify(run.output ?? {});
  const pr = /https:\/\/github\.com\/[^\s"']+\/pull\/\d+/.exec(
    `${output} ${snapshot.events.map((event) => JSON.stringify(event.data ?? {})).join(" ")}`,
  )?.[0];
  return [
    `Status: ${status}${run.pausedAt ? " (pausiert)" : ""}`,
    ...(run.errorMessage ? [`Fehler: ${run.errorMessage}`] : []),
    ...(open
      ? [`Offene Freigaben: ${open} (entscheiden in ${site}/app/approvals)`]
      : []),
    ...(pr ? [`Pull Request: ${pr}`] : []),
    ...(steps.length ? ["Letzte Schritte:", ...steps] : []),
    `In Osirus: ${site}/app/coding?session=${run.sessionId}`,
  ].join("\n");
}
