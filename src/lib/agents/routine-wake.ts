import "server-only";
import { QueueClient } from "@vercel/queue";
import { nextRoutineRun, type RoutineSchedule } from "./routine-schedule";
import { routinesDueBy } from "./routine-store";

// What starts a routine at its time.
//
// The platform's cron runs once a day, and its schedules start up to fifteen
// minutes late. A delayed queue message is on time: one for each planned time
// ahead. It carries the routine's id and nothing else; the database decides
// whether the routine is due.
//
// A message is delivered to the version of Osirus that sent it, and is gone
// when the platform deletes that version, which it does after a few newer
// ones. So a run never plans the next one: such a chain would stay with an old
// version or end with it. An hourly schedule (vercel.json), always delivered
// to the live version, plans the next hours instead, so a new version takes
// over within the hour. The daily cron plans a whole day, in case the schedule
// ever stops. Planning a time twice does no harm.

export const ROUTINE_TOPIC = "bot-routines";
/** The name of the hourly schedule in vercel.json. */
export const AHEAD_SCHEDULE = "bot-routines-ahead";
const HOUR_MS = 60 * 60 * 1000;
/** The hour until its next run, its delay of up to 15 minutes, and a spare. */
const HOURLY_HORIZON_MS = 3 * HOUR_MS;
/** A day and the hour within which the daily cron starts, twice. */
const HORIZON_MS = 26 * HOUR_MS;
/** How long an undelivered message stays useful past its time. */
const KEEP_SECONDS = 6 * 60 * 60;

export type RoutineMessage = { routineId: string };

let queue: QueueClient | null = null;
export function routineQueue() {
  return (queue ??= new QueueClient({ region: "fra1" }));
}

/** The planned time and every later one within the horizon. */
function timesAhead(
  next: Date,
  schedule: RoutineSchedule,
  now: Date,
  horizonMs: number,
) {
  const until = now.getTime() + horizonMs;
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
 * be sent, or is left to a later planning because it is further away.
 */
export async function wakeRoutine(
  routine: {
    id: string;
    nextRunAt: string | Date | null;
    schedule: RoutineSchedule;
  },
  options: { again?: string; now?: Date; horizonMs?: number } = {},
) {
  // Only where the platform delivers: not in tests or on a laptop.
  if (!process.env.VERCEL || !routine.nextRunAt) return false;
  const now = options.now ?? new Date();
  const times = timesAhead(
    new Date(routine.nextRunAt),
    routine.schedule,
    now,
    options.horizonMs ?? HORIZON_MS,
  );
  const sent = await Promise.all(
    times.map(async (at) => {
      const wait = at.getTime() - now.getTime();
      const delaySeconds = Math.max(0, Math.ceil(wait / 1000));
      const message: RoutineMessage = { routineId: routine.id };
      try {
        await routineQueue().send(ROUTINE_TOPIC, message, {
          delaySeconds,
          retentionSeconds: delaySeconds + KEEP_SECONDS,
          // One message per planned time, also when two requests plan it. Per
          // version, because an older version's message may go with it.
          idempotencyKey: [
            routine.id,
            at.toISOString(),
            process.env.VERCEL_DEPLOYMENT_ID,
            options.again,
          ].join(":"),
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

/** The wake-ups of every routine that is planned within the horizon. */
async function arm(now: Date, horizonMs: number, again?: string) {
  const due = await routinesDueBy(new Date(now.getTime() + horizonMs));
  let armed = 0;
  for (let index = 0; index < due.length; index += 10) {
    const sent = await Promise.all(
      due
        .slice(index, index + 10)
        .map((routine) => wakeRoutine(routine, { again, now, horizonMs })),
    );
    armed += sent.filter(Boolean).length;
  }
  return armed;
}

/** The hourly schedule. What this version already planned is not sent twice. */
export const armNextHours = (now = new Date()) => arm(now, HOURLY_HORIZON_MS);

/** The daily cron. Sends everything once more, in case a message got lost. */
export const armRoutines = (now = new Date()) =>
  arm(now, HORIZON_MS, now.toISOString().slice(0, 10));
