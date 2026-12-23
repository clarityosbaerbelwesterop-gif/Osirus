import { workRoutine } from "@/lib/agents/routine-run";
import {
  AHEAD_SCHEDULE,
  armNextHours,
  routineQueue,
  type RoutineMessage,
} from "@/lib/agents/routine-wake";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// The platform's queue calls this at a routine's time, and once an hour for
// the hourly schedule (vercel.json names the topic and the schedule). The route is not reachable from outside. Whoever calls it can only
// ask to look at one routine; whether that routine is due, and whose it is,
// is decided by the database (routine-store.ts claimRoutine).

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Not finished: the message comes back after this many seconds. */
class ComeBack extends Error {
  constructor(readonly seconds: number) {
    super("routine_again");
  }
}

let handler: ((request: Request) => Promise<Response>) | null = null;

export function POST(request: Request) {
  handler ??= routineQueue().handleCallback<
    Partial<RoutineMessage> & { name?: string }
  >(
    async (message) => {
      if (message?.name === AHEAD_SCHEDULE) {
        // Probe: only shows that the live version gets it.
        console.info(
          `schedule.probe ${JSON.stringify(message)} by=${process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7)} arm=${typeof armNextHours}`,
        );
        return;
      }
      const id = message?.routineId;
      if (typeof id !== "string" || !UUID.test(id)) return;
      const outcome = await workRoutine(id);
      if (outcome.kind === "again") throw new ComeBack(outcome.seconds);
    },
    {
      retry: (error) => ({
        afterSeconds: error instanceof ComeBack ? error.seconds : 120,
      }),
    },
  );
  return handler(request);
}
