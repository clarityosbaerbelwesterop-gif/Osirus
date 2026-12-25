import { z } from "zod";
import { guardAction, guardWrite, json } from "@/lib/product/api";
import { comeBack, goAway, markCoverSeen } from "@/lib/teams/absence";
import { NO_TEAM, refuse } from "@/lib/teams/api";
import { startCovers } from "@/lib/teams/cover-wake";
import { awaySchema } from "@/lib/teams/input";
import { AWAY_MESSAGE } from "@/lib/teams/task-types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Say that one is away until a day, and who covers. */
export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema: awaySchema,
    route: "teams.absence.start",
    limit: 10,
    maxBytes: 1024,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const outcome = await goAway(userId, guard.body);
  if (outcome === "no_team") return NO_TEAM();
  if (outcome !== "away" && outcome !== "changed")
    return refuse(409, outcome, AWAY_MESSAGE[outcome]);
  if (guard.body.cover !== "none") await startCovers(userId);
  return json({ away: true });
}

/** The person has read what was done for them. */
export async function PATCH(request: Request) {
  const guard = await guardWrite(request, {
    schema: z.object({ seen: z.literal(true) }),
    route: "teams.absence.seen",
    limit: 30,
    maxBytes: 256,
  });
  if (!guard.ok) return guard.response;
  await markCoverSeen(guard.identity.userId);
  return json({ seen: true });
}

/** Back again. Coming back twice is no mistake. */
export async function DELETE(request: Request) {
  const guard = await guardAction(request, {
    route: "teams.absence.end",
    limit: 10,
  });
  if (!guard.ok) return guard.response;
  await comeBack(guard.identity.userId);
  return json({ back: true });
}
