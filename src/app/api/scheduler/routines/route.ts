import { armNextHours } from "@/lib/agents/routine-wake";
import { armAnswers } from "@/lib/teams/answer-wake";
import { armCovers } from "@/lib/teams/cover-wake";
import {
  isSchedulerSecret,
  suppliedSchedulerSecret,
} from "@/lib/security/scheduler-secret";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Once an hour (vercel.json): plans the bots' routines for the next hours, and
// starts the AI on tasks of absent team members and on questions in a team's
// channels that nobody started yet.
// Only a number comes back; whoever holds the secret reads nobody's routines.
export async function GET(request: Request) {
  if (!isSchedulerSecret(suppliedSchedulerSecret(request)))
    return Response.json({ error: "unauthorized" }, { status: 401 });
  const [routines, covers, answers] = await Promise.all([
    armNextHours(),
    // The bots' routines must not wait for a problem in the team hub.
    armCovers().catch(() => 0),
    armAnswers().catch(() => 0),
  ]);
  const armed = routines + covers + answers;
  console.info(
    `routines.armed ${routines} covers.armed ${covers} answers.armed ${answers}`,
  );
  return Response.json({ armed }, { headers: { "Cache-Control": "no-store" } });
}
