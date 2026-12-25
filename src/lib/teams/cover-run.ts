import "server-only";
import { randomBytes } from "node:crypto";
import { modelAccessForUser } from "../gateway/access";
import { botAnswer, type CallUse } from "../gateway/answer";
import { coverPrompt } from "./cover-prompt";
import {
  claimCover,
  finishCover,
  loadCoverWork,
  type CoverEnd,
  type CoverResult,
  type CoverWork,
} from "./cover-store";
import { wakeCover } from "./cover-wake";
import { plainText } from "./input";
import { TASK_LIMITS } from "./task-types";

// The AI standing in for a member who is away: one task after the other, a
// report on each. It runs on that member's plan budget, or on their own key,
// with nobody watching, and it can do nothing but write the report: the call
// has no tools. What happens with the report (left on the task, or the task
// handed to a colleague) is decided by the database together with writing it
// (finish_cover in migration 050).

const ATTEMPTS = 2;
/** Most provider trouble is short. */
const RETRY_SECONDS = 180;
const ANSWER_MS = 100_000;
/** No new task after this: the function ends at 300 s. */
const ROUND_MS = 170_000;
/** As much as a daily routine of a bot may cost (agents/routines.ts). */
const CEILING = { costUsd: 0.15, maxTokens: 8_000 };
/** Even when the budget is said to be back any moment. */
const MIN_WAIT_MS = 10 * 60 * 1000;

export type CoverOutcome =
  | { kind: "done" }
  /** The message must come back: another worker is on it, or a second try. */
  | { kind: "again"; seconds: number };

/** Works through the tasks of one absence that are due. */
export async function workCover(absenceId: string): Promise<CoverOutcome> {
  const started = Date.now();
  let retry = false;
  for (;;) {
    if (Date.now() - started > ROUND_MS) {
      // The rest goes on in a function of its own; if that message gets
      // lost, the hourly round finds the tasks.
      await wakeCover(absenceId);
      return { kind: "done" };
    }
    const claim = await claimCover(absenceId);
    if (claim.kind === "busy")
      return { kind: "again", seconds: claim.seconds + 5 };
    if (claim.kind === "none")
      return retry
        ? { kind: "again", seconds: RETRY_SECONDS + 5 }
        : { kind: "done" };
    const ended = await cover({ absenceId, ...claim }, claim.kind === "spent");
    retry ||= ended === "again";
  }
}

async function cover(
  claim: { absenceId: string; taskId: string; attempt: number },
  spent: boolean,
): Promise<CoverEnd | "again"> {
  const started = Date.now();
  const use: CallUse = { costUsd: 0, tokens: 0 };
  const work = await loadCoverWork(claim.absenceId, claim.taskId);
  const result: CoverResult =
    spent || !work
      ? { kind: "failed" }
      : await write(work, use).catch((error: unknown) => {
          // The code, never the message: it could quote the task.
          const { code } = (error ?? {}) as { code?: unknown };
          console.error(
            "team.cover failed",
            typeof code === "string" ? code : "unknown",
          );
          return claim.attempt < ATTEMPTS
            ? {
                kind: "again" as const,
                again: new Date(Date.now() + RETRY_SECONDS * 1000),
              }
            : { kind: "failed" as const };
        });
  const ended = await finishCover(claim, result, notice(work, result));
  // Operator log: how it went, never what the task or the report says.
  console.info(
    JSON.stringify({
      event: "team.cover",
      result: result.kind,
      ended,
      attempt: claim.attempt,
      ms: Date.now() - started,
      costUsd: Math.round(use.costUsd * 1e6) / 1e6,
      tokens: use.tokens,
    }),
  );
  return result.kind === "again" && ended === "waiting" ? "again" : ended;
}

/** The report, or why there is none. Throws when no model could answer. */
async function write(work: CoverWork, use: CallUse): Promise<CoverResult> {
  const now = new Date();
  const access = await modelAccessForUser(work.identity.userId);
  const { quota } = access;
  // A used-up budget does not concern the member's own key: their provider
  // bills them for it.
  const budgetSpent = Boolean(quota && !quota.allowed);
  const answer = await botAnswer({
    identity: work.identity,
    user: { email: null },
    bot: null,
    content: coverPrompt(work, {
      now,
      // Not to be guessed by whoever writes in the task.
      mark: `=== ${randomBytes(6).toString("hex")} ===`,
    }),
    surface: "team",
    signal: AbortSignal.timeout(ANSWER_MS),
    access,
    ceiling: CEILING,
    ownKeysOnly: budgetSpent,
    onCall: (call) => {
      use.costUsd += call.costUsd;
      use.tokens += call.tokens;
    },
  });
  if ("error" in answer) {
    if (answer.error !== "quota_exhausted") throw noAnswer(answer.error);
    return {
      kind: "refused",
      again: new Date(
        now.getTime() + Math.max(MIN_WAIT_MS, quota?.retryAfterMs ?? 0),
      ),
    };
  }
  const report = plainText(answer.text).slice(0, TASK_LIMITS.report);
  if (!report) throw noAnswer("empty_response");
  return { kind: "report", report };
}

const noAnswer = (code: string) =>
  Object.assign(new Error("no model answered"), { code });

/** What the colleague reads who takes the task over. */
function notice(work: CoverWork | null, result: CoverResult) {
  if (!work) return { title: "Du übernimmst eine Aufgabe", body: "" };
  const { member, task } = work;
  const how =
    result.kind === "report"
      ? "Die KI hat sie vorbereitet, ihr Bericht steht in der Aufgabe."
      : result.kind === "refused"
        ? `Vorbereitet ist nichts, das Kontingent von ${member.name} ist aufgebraucht.`
        : "Einen Bericht der KI gibt es diesmal nicht.";
  return {
    title: `${member.name} ist abwesend: Du übernimmst eine Aufgabe`,
    body: `„${task.title}“. ${how}`,
  };
}
