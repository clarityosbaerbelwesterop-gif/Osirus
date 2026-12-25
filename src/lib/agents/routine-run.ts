import "server-only";
import { randomUUID } from "node:crypto";
import { mayWork } from "../byok/carry-on";
import { modelAccessForUser } from "../gateway/access";
import { answerModels, botAnswer, type CallUse } from "../gateway/answer";
import { citedSources, materialPrompt, webMaterial } from "../gateway/material";
import { withOwnProviders } from "../gateway/providers";
import { chatContext } from "../gateway/threads";
import { notify } from "../product/notifications";
import { displayBotName } from "./bot-name";
import { planBotWork } from "./bot-tool-call";
import {
  WORK_LIMITS,
  toolErrorText,
  workMaterial,
  type BotToolStep,
  type PlannedCall,
} from "./bot-tool-plan";
import {
  autoRuns,
  botToolCatalog,
  newToolBundle,
  prepareActions,
  runBotTool,
} from "./bot-tools";
import { runWorkLoop } from "./bot-work-loop";
import { recall } from "./memory-store";
import { botNote } from "./projects";
import { planningTask, routineTask, saidNothingNew } from "./routine-prompt";
import {
  MAX_ATTEMPTS,
  claimRoutine,
  releaseRoutine,
  settleRoutine,
  settleWithMessage,
  type RoutineClaim,
} from "./routine-store";
import { runCeilings } from "./routines";
import { getAgent } from "./store";

// One run of a bot's routine, with nobody watching.
//
// It is a bot turn as in the chat (bot-work-loop.ts): the bot reads what the
// person allowed it to read without asking, and everything that changes
// something or reaches other people goes on a card in its message. Nothing
// here ever runs such a call; only the person's approval in the chat does.

/** Tool work of one run: nobody waits, but the function ends at 300 s. */
const WORK_BUDGET_MS = 90_000;
const PLAN_BUDGET_MS = 25_000;
const ANSWER_BUDGET_MS = 110_000;
/** The share of a run's ceiling the tool work may use; the rest answers. */
const WORK_SHARE = 0.5;
/** Room for a model that thinks before it writes; the message is short. */
const ANSWER_TOKENS = 8_000;
/** A second attempt a little later: most provider trouble is short. */
const RETRY_SECONDS = 180;

/** How late a planned time still makes sense. */
const LATE_MS = {
  hourly: 60 * 60 * 1000,
  other: 6 * 60 * 60 * 1000,
};

export type RoutineOutcome =
  | { kind: "done"; status: string }
  /** The message must come back: another worker, or a second attempt. */
  | { kind: "again"; seconds: number };

/** Works on a routine's planned time, if it is due and nobody else does. */
export async function workRoutine(id: string): Promise<RoutineOutcome> {
  const taken = await claimRoutine(id);
  if (taken.kind === "none") return { kind: "done", status: "none" };
  if (taken.kind === "wait") return { kind: "again", seconds: taken.seconds };
  if (taken.kind === "spent") {
    await giveUp(taken.claim);
    return { kind: "done", status: "failed" };
  }
  const { claim } = taken;
  const started = Date.now();
  const use: CallUse = { costUsd: 0, tokens: 0 };
  let status: string;
  try {
    status = await run(claim, use);
  } catch (error) {
    status = "error";
    console.error(
      "routine.run failed",
      error instanceof Error ? error.name : "unknown",
    );
  }
  // Operator log: how it went, never what the bot read or wrote.
  console.info(
    JSON.stringify({
      event: "bot.routine",
      status,
      attempt: claim.attempt,
      cadence: claim.schedule.cadence,
      lateMs: started - claim.slot.getTime(),
      ms: Date.now() - started,
      costUsd: Math.round(use.costUsd * 1e6) / 1e6,
      tokens: use.tokens,
    }),
  );
  if (status !== "error") return { kind: "done", status };
  if (claim.attempt < MAX_ATTEMPTS) {
    await releaseRoutine(claim);
    return { kind: "again", seconds: RETRY_SECONDS };
  }
  await giveUp(claim);
  return { kind: "done", status: "failed" };
}

/** Ends a planned time that did not work out, and says so once a day. */
async function giveUp(claim: RoutineClaim) {
  if (!(await settleRoutine(claim, "failed"))) return;
  await notify(claim.identity, {
    kind: "automation_failed",
    title: `Routine „${claim.name}“ hat nicht geklappt`,
    body: "Dein Bot hat es zweimal versucht. Beim nächsten Termin läuft die Routine wieder.",
    dedupeKey: `routine:${claim.id}:failed:${claim.slot.toISOString().slice(0, 10)}`,
    automationId: claim.id,
  });
}

async function run(claim: RoutineClaim, use: CallUse): Promise<string> {
  const { identity, schedule } = claim;
  const now = new Date();
  const hourly = schedule.cadence === "hourly";
  if (
    now.getTime() - claim.slot.getTime() >
    LATE_MS[hourly ? "hourly" : "other"]
  ) {
    await settleRoutine(claim, "missed", now);
    return "missed";
  }
  // Read as the person: a bot they can no longer reach is no bot of theirs.
  const bot = await getAgent(identity, claim.agentId);
  if (!bot || bot.status !== "active") {
    await settleRoutine(claim, "missed", now);
    return "paused";
  }
  const access = await modelAccessForUser(identity.userId);
  if (!(await mayWork(identity, access))) return skipForQuota(claim, now);

  const ceilings = runCeilings(schedule.cadence);
  const maxCostUsd = claim.maxCostUsd ?? ceilings.maxCostUsd;
  const maxTokens = claim.maxTokens ?? ceilings.maxTokens;
  const onCall = (call: CallUse) => {
    use.costUsd += call.costUsd;
    use.tokens += call.tokens;
  };
  const signal = AbortSignal.timeout(WORK_BUDGET_MS + ANSWER_BUDGET_MS);
  const [catalog, note, memories, web, earlier, models] = await Promise.all([
    botToolCatalog(identity, {
      botId: bot.id,
      sessionId: claim.sessionId,
      demo: access.freeOnly,
    }),
    botNote(identity, bot.id).catch(() => ""),
    recall(identity, bot.id, claim.objective).catch(() => ""),
    claim.web
      ? webMaterial({ message: claim.objective, search: true, signal })
      : Promise.resolve([]),
    claim.sessionId
      ? chatContext(identity, claim.sessionId, 6).catch(() => null)
      : Promise.resolve(null),
    // Choosing the next tool is easy work: an everyday model does it, so
    // the run's ceiling is left for reading well and writing well.
    answerModels({
      identity,
      access,
      bot,
      message: claim.objective,
      tier: hourly ? "fast" : "balanced",
    }),
  ]);
  const moment = { now, schedule, lastRunAt: claim.lastRunAt };

  return withOwnProviders(models.own, async () => {
    const worked = await useTools();
    if (worked.quota) return skipForQuota(claim, now);
    const { steps, actions } = worked;
    const bundle = actions.length
      ? newToolBundle({ askedBy: identity.userId, steps, actions, catalog })
      : null;
    const cards = bundle?.actions ?? [];
    const material = materialPrompt({ web, passages: [], now });
    const content = [
      routineTask({
        name: claim.name,
        objective: claim.objective,
        ...moment,
        actions: cards,
        previous:
          earlier?.turns.findLast((turn) => turn.role === "assistant")
            ?.content ?? null,
        maySkip: hourly && !cards.length,
      }),
      note
        ? `Private Notiz für diesen Bot, nur als Kontext verwenden: ${note}`
        : "",
      memories,
      material.prompt,
      workMaterial({ steps }),
    ]
      .filter((part) => part.trim())
      .join("\n\n");
    const answer = await botAnswer({
      identity,
      user: { email: null },
      bot,
      content,
      surface: "routine",
      sessionId: claim.sessionId,
      signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_BUDGET_MS)]),
      access,
      ...(hourly ? { tier: "balanced" as const } : {}),
      ceiling: {
        costUsd: Math.max(0, maxCostUsd - use.costUsd),
        maxTokens: Math.max(
          2_000,
          Math.min(ANSWER_TOKENS, maxTokens - use.tokens),
        ),
      },
      onCall,
    });
    if ("error" in answer) {
      if (answer.error === "quota_exhausted") return skipForQuota(claim, now);
      throw new Error(answer.error);
    }
    if (hourly && !cards.length && saidNothingNew(answer.text)) {
      await settleRoutine(claim, "quiet");
      return "quiet";
    }
    const sources = citedSources(answer.text, material.sources);
    const saved = await settleWithMessage(claim, {
      content: answer.text,
      metadata: {
        surface: "ai",
        botId: bot.id,
        routine: {
          id: claim.id,
          name: claim.name,
          objective: claim.objective,
        },
        ...(bundle ? { toolBundle: bundle } : {}),
        // The card carries its reads itself.
        ...(steps.length && !bundle ? { toolSteps: steps } : {}),
        ...(sources.length ? { sources } : {}),
      },
    });
    if (!saved) return "lost";
    const name = displayBotName(bot.name);
    await notify(identity, {
      kind: "bot_message",
      title: cards.length
        ? `${name} wartet auf deine Freigabe`
        : `${name} hat dir geschrieben`,
      body: claim.name,
      dedupeKey: `routine:${claim.id}:${claim.slot.toISOString()}`,
      automationId: claim.id,
    });
    return "completed";
  });

  async function useTools(): Promise<{
    steps: BotToolStep[];
    actions: PlannedCall[];
    quota?: boolean;
  }> {
    if (!catalog.length) return { steps: [], actions: [] };
    const byId = new Map(catalog.map((tool) => [tool.id, tool]));
    let quota = false;
    const plan = async (steps: readonly BotToolStep[], left: number) => {
      // Half of the ceiling is kept for the answer: a run that only read
      // and then had nothing left to write with would be money for nothing.
      if (
        use.costUsd >= maxCostUsd * WORK_SHARE ||
        use.tokens >= maxTokens * WORK_SHARE
      )
        return [];
      return planBotWork({
        identity,
        sessionId: claim.sessionId,
        models: models.candidates,
        botName: bot!.name,
        message: planningTask({ objective: claim.objective, ...moment }),
        catalog,
        steps,
        left,
        autoRuns,
        signal,
        budgetMs: PLAN_BUDGET_MS,
        onCall,
      });
    };
    const loop = await runWorkLoop(null, {
      plan,
      read: (call, readSignal) => {
        const tool = byId.get(call.toolId);
        if (!tool) throw new Error("tool_missing");
        return runBotTool(
          identity,
          tool,
          call.arguments,
          readSignal,
          WORK_LIMITS.resultChars,
        );
      },
      autoRuns: (toolId) => {
        const tool = byId.get(toolId);
        return tool ? autoRuns(tool) : false;
      },
      labelOf: (toolId) => (byId.get(toolId)?.title ?? toolId).slice(0, 160),
      newId: () => randomUUID(),
      errorText: toolErrorText,
      signal,
      limits: { budgetMs: WORK_BUDGET_MS },
    });
    // The planner found nobody to ask. Without having read anything the bot
    // would write a briefing out of thin air, so the run is tried again.
    if (loop.stoppedBy === "planner" && !loop.steps.length) {
      const again = await modelAccessForUser(identity.userId);
      quota = !(await mayWork(identity, again));
      if (!quota) throw new Error("planner_unavailable");
    }
    const { actions, failed } = await prepareActions(loop.actions, catalog);
    return { steps: [...loop.steps, ...failed], actions, quota };
  }
}

/**
 * The plan's quota is used up: this time is left out, nothing is retried,
 * and the person hears it once, however many routines and times it hits.
 */
async function skipForQuota(claim: RoutineClaim, now: Date) {
  await settleRoutine(claim, "skipped", now);
  const { quota } = await modelAccessForUser(claim.identity.userId);
  const spent = quota?.windows.filter((window) => window.exhausted) ?? [];
  const weekly = spent.some((window) => window.window === "weekly");
  // The weekly window's end moves with every call, so the notice is keyed by
  // the calendar: once a day for the 5-hour window, once a week for the other.
  const day = Math.floor(now.getTime() / 86_400_000);
  await notify(claim.identity, {
    kind: "routine_skipped",
    title: "Deine Routinen machen Pause",
    body: weekly
      ? "Dein Wochenkontingent ist aufgebraucht. Sobald es sich erneuert, laufen deine Routinen von selbst weiter."
      : "Dein 5-Stunden-Kontingent ist aufgebraucht. Sobald es sich erneuert, laufen deine Routinen von selbst weiter.",
    dedupeKey: weekly
      ? `routine-quota:week:${Math.floor(day / 7)}`
      : `routine-quota:day:${day}`,
    automationId: claim.id,
  });
  return "skipped";
}
