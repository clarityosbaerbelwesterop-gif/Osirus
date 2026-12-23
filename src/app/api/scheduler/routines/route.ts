import { armNextHours } from "@/lib/agents/routine-wake";
import {
  isSchedulerSecret,
  suppliedSchedulerSecret,
} from "@/lib/security/scheduler-secret";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Once an hour (vercel.json): plans the bots' routines for the next hours.
// Only a number comes back; whoever holds the secret reads nobody's routines.
export async function GET(request: Request) {
  if (!isSchedulerSecret(suppliedSchedulerSecret(request)))
    return Response.json({ error: "unauthorized" }, { status: 401 });
  const armed = await armNextHours();
  console.info(`routines.armed ${armed}`);
  return Response.json({ armed }, { headers: { "Cache-Control": "no-store" } });
}
