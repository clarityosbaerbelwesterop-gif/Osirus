import { workRoutine } from "@/lib/agents/routine-run";
import { routineQueue, type RoutineMessage } from "@/lib/agents/routine-wake";
import type { AnswerMessage } from "@/lib/teams/answer-wake";
import type { CoverMessage } from "@/lib/teams/cover-wake";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// The platform's queue calls this at a routine's time (vercel.json names the
// topic). The route is not reachable from outside. Whoever calls it can only
// ask to look at one routine; whether that routine is due, and whose it is,
// is decided by the database (routine-store.ts claimRoutine). The same holds
// for the other messages on this topic: the tasks of a team's absent member
// (teams/cover-run.ts), named by the absence, and what somebody asked the AI
// in a team's channel (teams/answer-run.ts), named by the person.

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Not finished: the message comes back after this many seconds. */
class ComeBack extends Error {
  constructor(readonly seconds: number) {
    super("routine_again");
  }
}

type Message = Partial<RoutineMessage & CoverMessage & AnswerMessage>;

/** The work a message names, or null when it names none. */
async function work(message: Message | null) {
  const { routineId, absenceId, askerId } = message ?? {};
  const known = (id: unknown): id is string =>
    typeof id === "string" && UUID.test(id);
  if (known(routineId)) return workRoutine(routineId);
  if (known(absenceId))
    return (await import("@/lib/teams/cover-run")).workCover(absenceId);
  if (known(askerId))
    return (await import("@/lib/teams/answer-run")).workAnswers(askerId);
  return null;
}

let handler: ((request: Request) => Promise<Response>) | null = null;

export function POST(request: Request) {
  handler ??= routineQueue().handleCallback<Message>(
    async (message) => {
      const outcome = await work(message);
      if (outcome?.kind === "again") throw new ComeBack(outcome.seconds);
    },
    {
      retry: (error) => ({
        afterSeconds: error instanceof ComeBack ? error.seconds : 120,
      }),
    },
  );
  return handler(request);
}
