import "server-only";
import { QueueClient } from "@vercel/queue";
import { nextRoutineRun, type RoutineSchedule } from "./routine-schedule";
import { routinesDueBy } from "./routine-store";

// What starts a routine at its time.
//
// The platform's cron runs once a day, so it cannot. A delayed queue message
// can: one for each planned time of the next day. It carries the routine's id
// and nothing else; the database decides whether the routine is due.
//
// A message is delivered to the version of Osirus that sent it, also after a
// newer one went live. So a run never plans the next one: such a chain would
// stay with an old version for good. The daily cron, always the live version,
// plans the day ahead (armRoutines), so an old version is done within a day.
// It also makes up for lost messages: one costs at most one run.

export const ROUTINE_TOPIC = "bot-routines";
/** A day and the hour within which the daily cron starts, twice. */
const HORIZON_MS = 26 * 60 * 60 * 1000;
/** How long an undelivered message stays useful past its time. */
const KEEP_SECONDS = 6 * 60 * 60;

export type RoutineMessage = { routineId: string };

let queue: QueueClient | null = null;
export function routineQueue() {
  return (queue ??= new QueueClient({ region: "fra1" }));
}

/** The planned time and every later one within the horizon. */
export function timesAhead(next: Date, schedule: RoutineSchedule, now: Date) {
  const until = now.getTime() + HORIZON_MS;
  const times: Date[] = [];
  // A time that has passed is one run now; the ones after it count from here.
  for (
    let at = next;
    at.getTime() <= until;
    at = nextRoutineRun(schedule, new Date(Math.max(at.getTime(), +now)))
  )
    times.push(at);
  return times;
}

/**
 * Plans the wake-ups for the coming day. False when the first one could not
 * be sent, or is left to the daily cron because it is further away.
 */
export async function wakeRoutine(
  routine: {
    id: string;
    nextRunAt: string | Date | null;
    schedule: RoutineSchedule;
  },
  options: { again?: string; now?: Date } = {},
) {
  // Only where the platform delivers: not in tests or on a laptop.
  if (!process.env.VERCEL || !routine.nextRunAt) return false;
  const now = options.now ?? new Date();
  const times = timesAhead(new Date(routine.nextRunAt), routine.schedule, now);
  const sent = await Promise.all(
    times.map(async (at) => {
      const wait = at.getTime() - now.getTime();
      const delaySeconds = Math.max(0, Math.ceil(wait / 1000));
      const message: RoutineMessage = { routineId: routine.id };
      try {
        await routineQueue().send(ROUTINE_TOPIC, message, {
          delaySeconds,
          retentionSeconds: delaySeconds + KEEP_SECONDS,
          // One message per planned time, also when two requests plan it.
          idempotencyKey: `${routine.id}:${at.toISOString()}${options.again ? `:${options.again}` : ""}`,
        });
        return true;
      } catch (error) {
        console.error(
          "routine.wake failed",
          error instanceof Error ? error.name : "unknown",
        );
        return false;
      }
    }),
  );
  return sent[0] ?? false;
}

/** The daily cron: the wake-ups for everything planned until its next run. */
export async function armRoutines(now = new Date()) {
  const due = await routinesDueBy(new Date(now.getTime() + HORIZON_MS));
  const again = now.toISOString().slice(0, 10);
  let armed = 0;
  for (let index = 0; index < due.length; index += 10) {
    const sent = await Promise.all(
      due
        .slice(index, index + 10)
        .map((routine) => wakeRoutine(routine, { again, now })),
    );
    armed += sent.filter(Boolean).length;
  }
  return armed;
}
