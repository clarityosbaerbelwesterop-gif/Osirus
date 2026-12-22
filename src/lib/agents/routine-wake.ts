import "server-only";
import { Queue } from "@vercel/queue";
import { nextPlanned, routinesDueBy } from "./routine-store";

// What starts a routine at its time.
//
// The platform's cron runs once a day, so it cannot. A delayed queue message
// can: it is sent when a routine is planned and delivered at its time, to
// whichever version of Osirus is live by then. It carries the routine's id
// and nothing else; the database decides whether the routine is due.
//
// A message is only sent for times within the next day. Later times are left
// to the daily cron (armRoutines), which also sends again for everything
// whose message got lost, so one lost message costs at most one run.

export const ROUTINE_TOPIC = "bot-routines";
/** A day and the hour within which the daily cron starts, twice. */
const HORIZON_MS = 26 * 60 * 60 * 1000;
/** How long an undelivered message stays useful past its time. */
const KEEP_SECONDS = 6 * 60 * 60;

export type RoutineMessage = { routineId: string };

let queue: Queue | null = null;
export function routineQueue() {
  return (queue ??= new Queue({ region: "fra1" }));
}

/** Plans the wake-up for one time. False when nothing was sent. */
export async function wakeRoutine(
  routineId: string,
  at: Date,
  options: { again?: string; now?: Date } = {},
) {
  // Only where the platform delivers: not in tests or on a laptop.
  if (!process.env.VERCEL) return false;
  const wait = at.getTime() - (options.now ?? new Date()).getTime();
  if (wait > HORIZON_MS) return false;
  const delaySeconds = Math.max(0, Math.ceil(wait / 1000));
  try {
    const message: RoutineMessage = { routineId };
    await routineQueue().send(ROUTINE_TOPIC, message, {
      delaySeconds,
      retentionSeconds: delaySeconds + KEEP_SECONDS,
      // One message per planned time, also when two requests plan it.
      idempotencyKey: `${routineId}:${at.toISOString()}${options.again ? `:${options.again}` : ""}`,
    });
    return true;
  } catch (error) {
    console.error(
      "routine.wake failed",
      error instanceof Error ? error.name : "unknown",
    );
    return false;
  }
}

/** After a time is settled: the wake-up for the next one. */
export async function wakeNext(routineId: string) {
  const at = await nextPlanned(routineId).catch(() => null);
  return at ? wakeRoutine(routineId, at) : false;
}

/** The daily cron: a wake-up for everything planned until its next run. */
export async function armRoutines(now = new Date()) {
  const due = await routinesDueBy(new Date(now.getTime() + HORIZON_MS));
  const again = now.toISOString().slice(0, 10);
  let armed = 0;
  for (let index = 0; index < due.length; index += 20) {
    const sent = await Promise.all(
      due
        .slice(index, index + 20)
        .map((entry) => wakeRoutine(entry.id, entry.at, { again, now })),
    );
    armed += sent.filter(Boolean).length;
  }
  return armed;
}
