import { workRoutine } from "@/lib/agents/routine-run";
import { routineQueue, type RoutineMessage } from "@/lib/agents/routine-wake";
import type { CoverMessage } from "@/lib/teams/cover-wake";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// The platform's queue calls this at a routine's time (vercel.json names the
// topic). The route is not reachable from outside. Whoever calls it can only
// ask to look at one routine; whether that routine is due, and whose it is,
// is decided by the database (routine-store.ts claimRoutine). The same holds
// for the other message on this topic: the tasks of a team's absent member
// (teams/cover-run.ts), named by the absence.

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
    Partial<RoutineMessage & CoverMessage>
  >(
    async (message) => {
      const id = message?.routineId ?? message?.absenceId;
      if (typeof id !== "string" || !UUID.test(id)) return;
      const outcome = message.routineId
        ? await workRoutine(id)
        : await (await import("@/lib/teams/cover-run")).workCover(id);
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
