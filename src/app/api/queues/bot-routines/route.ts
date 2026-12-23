import { workRoutine } from "@/lib/agents/routine-run";
import {
  routineQueue,
  wakeNext,
  type RoutineMessage,
} from "@/lib/agents/routine-wake";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// The platform's queue calls this at a routine's time (vercel.json names the
// topic). The route is not reachable from outside. Whoever calls it can only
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
  handler ??= routineQueue().handleCallback<RoutineMessage>(
    async (message) => {
      const probe = (message as { probe?: string } | null)?.probe;
      if (probe) {
        const count = (globalThis as { probes?: number }).probes ?? 0;
        (globalThis as { probes?: number }).probes = count + 1;
        console.info(
          `queue.probe delivered sent=${probe} now=${new Date().toISOString()} try=${count + 1}`,
        );
        if (count === 0) throw new ComeBack(30);
        return;
      }
      const id = message?.routineId;
      if (typeof id !== "string" || !UUID.test(id)) return;
      const outcome = await workRoutine(id);
      if (outcome.kind === "again") throw new ComeBack(outcome.seconds);
      if (outcome.status !== "none") await wakeNext(id);
    },
    {
      retry: (error) => ({
        afterSeconds: error instanceof ComeBack ? error.seconds : 120,
      }),
    },
  );
  return handler(request);
}
