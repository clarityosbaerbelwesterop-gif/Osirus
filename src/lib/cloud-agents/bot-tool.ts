import "server-only";
import { after } from "next/server";
import { z } from "zod";
import type { BotTool } from "@/lib/agents/bot-tools";
import type { ProductIdentity } from "@/lib/auth/bootstrap";
import {
  githubListMessage,
  listGrantedRepositories,
} from "@/lib/connectors/github";
import {
  CLOUD_AGENT_GUIDANCE,
  CLOUD_AGENT_TOOL,
  cloudAgentWorthwhile,
} from "./for-bots";
import { titleFromGoal } from "./goal";

// "Cloud Agent starten" as a tool of bots. A bot only ever proposes it: the
// start waits on the card like every action, with the goal, the repository
// and the branch written out, and what the person approved there is what
// starts (agents/bot-tools.ts). The agent has the bot as its origin, and
// settle.ts writes into the bot's room when it is over.

const startInput = z.object({
  goal: z.string().trim().min(1).max(20_000),
  /** owner/name; left out for work on an empty computer of its own. */
  repository: z.string().trim().max(300).optional(),
  branch: z.string().trim().max(100).optional(),
  /** Everything up to the pull request, without asking in between. */
  withoutAsking: z.boolean().optional(),
});

const text = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

/** The one repository of the person's grant that `value` names. */
async function repositoryNamed(identity: ProductIdentity, value: string) {
  const listed = await listGrantedRepositories(identity);
  if (!listed.ok)
    throw new Error(
      `${githubListMessage(listed.error, listed.status)} Unter „Verbindungen“ kannst du das ändern.`,
    );
  const wanted = value
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "")
    .replace(/(?:\.git)?\/*$/, "")
    .toLowerCase();
  const found = listed.repositories.filter((repository) => {
    const name = repository.name.toLowerCase();
    return wanted.includes("/")
      ? `${repository.owner.toLowerCase()}/${name}` === wanted
      : name === wanted;
  });
  if (found.length === 1) return found[0]!;
  const shown = value.slice(0, 80);
  throw new Error(
    found.length
      ? `„${shown}“ gibt es mehrmals: ${found
          .slice(0, 3)
          .map((repository) => `${repository.owner}/${repository.name}`)
          .join(", ")}. Sag mir, welches du meinst.`
      : `„${shown}“ gehört nicht zu deiner GitHub-Verbindung.`,
  );
}

export function cloudAgentTool(
  identity: ProductIdentity,
  turn: { botId: string; sessionId: string | null; demo?: boolean },
): BotTool {
  return {
    ...CLOUD_AGENT_TOOL,
    // The free plan's demo is labelled where it is offered.
    title: `${CLOUD_AGENT_TOOL.title}${turn.demo ? " (Demo)" : ""}`,
    trust: "builtin",
    effect: "external",
    risk: "medium",
    arms: ["general"],
    inputSchema: startInput,
    wanted: cloudAgentWorthwhile,
    guidance: CLOUD_AGENT_GUIDANCE,
    goesOn: true,
    // The card shows what will start: the repository as it is really called
    // and the branch it starts from, not what the planner made of them.
    prepare: async (args) => {
      const goal = text(args.goal);
      if (!goal) throw new Error("Für den Cloud Agent fehlt noch das Ziel.");
      if (!text(args.repository)) return { goal };
      const repository = await repositoryNamed(identity, text(args.repository));
      return {
        goal,
        repository: `${repository.owner}/${repository.name}`,
        branch: text(args.branch) || repository.defaultBranch,
        withoutAsking: args.withoutAsking === true,
      };
    },
    run: async (input, context) => {
      const { goal, repository, branch, withoutAsking } = input as z.infer<
        typeof startInput
      >;
      const place = repository
        ? await repositoryNamed(identity, repository)
        : null;
      // On an empty computer there is nothing of the person's to ask about. In
      // a repository its commands and its pull request ask, unless the card
      // said otherwise.
      const asks = Boolean(place) && !withoutAsking;
      const [{ startCloudAgent }, { requestUser }] = await Promise.all([
        import("./start"),
        import("./api"),
      ]);
      const started = await startCloudAgent({
        identity,
        user: await requestUser(),
        // The approved action's own id: approved once, started once.
        requestId: context.runId,
        goal,
        repository: place && {
          url: `https://github.com/${place.owner}/${place.name}`,
          branch: branch || place.defaultBranch,
        },
        settings: {
          permission: asks ? "accept-edits" : "autonomous",
          model: null,
          effort: null,
        },
        origin: { botId: turn.botId, botSessionId: turn.sessionId },
      }).catch(() => {
        throw new Error(
          "Der Cloud Agent konnte nicht starten. Versuch es gleich noch einmal.",
        );
      });
      if (!started.ok) throw new Error(started.message);
      // It begins now and outlives the answer: the function waits for it.
      const work = started.work?.().catch(() => undefined);
      if (work) after(() => work);
      return {
        gestartet: true,
        titel: titleFromGoal(goal),
        link: `/app/cloud/${started.cloudAgentId}`,
        danach: `Er arbeitet jetzt allein weiter. ${
          asks
            ? "Vor Befehlen und vor dem Pull Request fragt er: unter „Freigaben“ und auf seiner Seite. "
            : ""
        }Was herauskommt, steht am Ende hier im Chat.`,
      };
    },
  };
}
