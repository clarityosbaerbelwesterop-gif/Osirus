import "server-only";
import { randomBytes } from "node:crypto";
import { modelAccessForUser } from "../gateway/access";
import { botAnswer, type CallUse } from "../gateway/answer";
import { answerPrompt } from "./answer-prompt";
import {
  answerAwaited,
  claimAnswer,
  finishAnswer,
  loadAnswerWork,
  type AnswerResult,
} from "./answer-store";
import { wakeAnswers } from "./answer-wake";
import { CHANNEL_LIMITS } from "./channel-types";
import { plainText } from "./input";

// The AI answering in the channels: a person's questions one after the other,
// each answered once, on the budget or the own key of whoever asked. It can do
// nothing but write that answer: the call has no tools.

const ATTEMPTS = 2;
/** Most provider trouble is short, and somebody is waiting. */
const RETRY_SECONDS = 20;
/** The lease in migration 053 is longer than this. */
const ANSWER_MS = 100_000;
/** No new question after this: the function ends at 300 s. */
const ROUND_MS = 170_000;
/** As much as a task taken over for somebody who is away (cover-run.ts). */
const CEILING = { costUsd: 0.15, maxTokens: 8_000 };
/** How often to look whether the answer is still wanted. */
const LOOK_MS = 2_500;

export type AnswerOutcome =
  | { kind: "done" }
  /** Come back then: another worker is on it, or for a second try. */
  | { kind: "again"; seconds: number };

/** Works through the questions a person has asked. */
export async function workAnswers(askerId: string): Promise<AnswerOutcome> {
  const started = Date.now();
  for (;;) {
    // The rest goes on in a function of its own, where there is one.
    if (Date.now() - started > ROUND_MS && (await wakeAnswers(askerId)))
      return { kind: "done" };
    const claim = await claimAnswer(askerId);
    if (claim.kind === "none") return { kind: "done" };
    if (claim.kind === "wait")
      return { kind: "again", seconds: claim.seconds + 1 };
    await answer(askerId, claim);
  }
}

async function answer(
  askerId: string,
  claim: { answerId: string; attempt: number },
) {
  const started = Date.now();
  const use: CallUse = { costUsd: 0, tokens: 0 };
  const stop = new AbortController();
  const looking = setInterval(() => {
    answerAwaited(askerId, claim.answerId).then(
      (awaited) => {
        if (!awaited) stop.abort();
      },
      () => undefined,
    );
  }, LOOK_MS);
  const result = await write(askerId, claim.answerId, use, stop.signal)
    .catch((error: unknown): AnswerResult => {
      if (stop.signal.aborted) return { kind: "failed" };
      // The code, never the message: it could quote the question.
      const { code } = (error ?? {}) as { code?: unknown };
      console.error(
        "team.answer failed",
        typeof code === "string" ? code : "unknown",
      );
      return claim.attempt < ATTEMPTS
        ? {
            kind: "again",
            again: new Date(Date.now() + RETRY_SECONDS * 1000),
          }
        : { kind: "failed" };
    })
    .finally(() => clearInterval(looking));
  // Stopped is settled already, and may have been asked for again since.
  const ended = stop.signal.aborted
    ? "stopped"
    : await finishAnswer(claim, result);
  // Operator log: how it went, never what was asked or answered.
  console.info(
    JSON.stringify({
      event: "team.answer",
      result: result.kind,
      ended,
      attempt: claim.attempt,
      ms: Date.now() - started,
      costUsd: Math.round(use.costUsd * 1e6) / 1e6,
      tokens: use.tokens,
    }),
  );
}

/** The answer, or why there is none. Throws when no model could answer. */
async function write(
  askerId: string,
  answerId: string,
  use: CallUse,
  stop: AbortSignal,
): Promise<AnswerResult> {
  const work = await loadAnswerWork(askerId, answerId);
  if (!work) return { kind: "failed" };
  const answer = await botAnswer({
    identity: work.identity,
    user: { email: null },
    bot: null,
    content: answerPrompt(work, {
      now: new Date(),
      // Not to be guessed by whoever writes in the channel.
      mark: `=== ${randomBytes(6).toString("hex")} ===`,
    }),
    surface: "team",
    signal: AbortSignal.timeout(ANSWER_MS),
    stop,
    access: await modelAccessForUser(askerId),
    ceiling: CEILING,
    onCall: (call) => {
      use.costUsd += call.costUsd;
      use.tokens += call.tokens;
    },
  });
  if ("error" in answer) {
    if (answer.error === "quota_exhausted") return { kind: "refused" };
    throw noAnswer(answer.error);
  }
  const text = plainText(answer.text).slice(0, CHANNEL_LIMITS.answer);
  if (!text) throw noAnswer("empty_response");
  return { kind: "answer", text };
}

const noAnswer = (code: string) =>
  Object.assign(new Error("no model answered"), { code });
