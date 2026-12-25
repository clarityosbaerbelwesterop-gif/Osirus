import "server-only";
import { randomUUID } from "node:crypto";
import { ROUTINE_TOPIC, routineQueue } from "../agents/routine-wake";
import { dueCovers } from "./cover-store";

// What starts the AI for an absent member: the queue of the bots' routines
// (agents/routine-wake.ts), with a message of its own. A change that makes a
// task due sends one right away; the hourly call sends one for everything
// that is due then, so a lost message costs an hour and not the report. The
// message names the absence and nothing else, the database decides what is
// due.

/** How long an undelivered message stays useful: the next round is hourly. */
const KEEP_SECONDS = 2 * 60 * 60;

export type CoverMessage = { absenceId: string };

/** Starts work on an absence. Sent once per key, by default every time. */
export async function wakeCover(absenceId: string, key: string = randomUUID()) {
  // Only where the platform delivers: not in tests or on a laptop.
  if (!process.env.VERCEL) return false;
  const message: CoverMessage = { absenceId };
  try {
    await routineQueue().send(ROUTINE_TOPIC, message, {
      retentionSeconds: KEEP_SECONDS,
      idempotencyKey: `cover:${absenceId}:${key}`,
    });
    return true;
  } catch (error) {
    console.error(
      "team.cover_wake failed",
      error instanceof Error ? error.name : "unknown",
    );
    return false;
  }
}

/**
 * After a change that can make tasks of this member due: they went away, or
 * got a task while away. Never breaks the change itself; what it misses, the
 * hourly round finds.
 */
export async function startCovers(memberId: string): Promise<void> {
  try {
    const due = await dueCovers(memberId);
    await Promise.all(due.map((absence) => wakeCover(absence)));
  } catch (error) {
    console.error(
      "team.cover_start failed",
      error instanceof Error ? error.name : "unknown",
    );
  }
}

/** The hourly round and the daily cron: everything that is due now. */
export async function armCovers(now = new Date()): Promise<number> {
  const due = await dueCovers(null);
  const hour = now.toISOString().slice(0, 13);
  let armed = 0;
  for (let index = 0; index < due.length; index += 10) {
    const sent = await Promise.all(
      due.slice(index, index + 10).map((absence) => wakeCover(absence, hour)),
    );
    armed += sent.filter(Boolean).length;
  }
  return armed;
}
