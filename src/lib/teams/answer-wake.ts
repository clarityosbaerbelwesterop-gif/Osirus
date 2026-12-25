import "server-only";
import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { ROUTINE_TOPIC, routineQueue } from "../agents/routine-wake";
import { dueAnswers } from "./answer-store";

// What starts the AI after somebody asked it in a channel: the queue of the
// bots' routines, with a message of its own, as for absent members
// (cover-wake.ts). The queue brings a message back when a worker was lost.
// The message names who asked and nothing else; the database decides what is
// to be answered.

/** How long an undelivered message stays useful: the next round is hourly. */
const KEEP_SECONDS = 2 * 60 * 60;

export type AnswerMessage = { askerId: string };

/** Starts work on a person's questions. Sent once per key, by default every time. */
export async function wakeAnswers(askerId: string, key: string = randomUUID()) {
  // Only where the platform delivers: not in tests or on a laptop.
  if (!process.env.VERCEL) return false;
  const message: AnswerMessage = { askerId };
  try {
    await routineQueue().send(ROUTINE_TOPIC, message, {
      retentionSeconds: KEEP_SECONDS,
      idempotencyKey: `answer:${askerId}:${key}`,
    });
    return true;
  } catch (error) {
    console.error(
      "team.answer_wake failed",
      error instanceof Error ? error.name : "unknown",
    );
    return false;
  }
}

/**
 * After somebody asked, once they have their own message back. Without a
 * queue the answer is written in what is left of the request (the routes
 * that call this have the time for it).
 */
export function startAnswers(askerId: string) {
  after(async () => {
    if (!(await wakeAnswers(askerId))) await answerHere(askerId);
  });
}

async function answerHere(askerId: string) {
  try {
    const { workAnswers } = await import("./answer-run");
    for (;;) {
      const outcome = await workAnswers(askerId);
      if (outcome.kind === "done") return;
      await new Promise((resolve) =>
        setTimeout(resolve, outcome.seconds * 1000),
      );
    }
  } catch (error) {
    console.error(
      "team.answer_here failed",
      error instanceof Error ? error.name : "unknown",
    );
  }
}

/** The hourly round and the daily cron: every question that is still open. */
export async function armAnswers(now = new Date()): Promise<number> {
  const due = await dueAnswers();
  const hour = now.toISOString().slice(0, 13);
  let armed = 0;
  for (let index = 0; index < due.length; index += 10) {
    const sent = await Promise.all(
      due.slice(index, index + 10).map((asker) => wakeAnswers(asker, hour)),
    );
    armed += sent.filter(Boolean).length;
  }
  return armed;
}
