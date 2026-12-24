import { z } from "zod";
import { guardAction, guardWrite, json } from "@/lib/product/api";
import { callersTeam, managedTeam, refuse } from "@/lib/teams/api";
import { teamPlansOffered } from "@/lib/teams/order";
import { createTeam, dissolveTeam, renameTeam } from "@/lib/teams/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const schema = z.object({
  name: z
    .string()
    .transform((value) => value.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(2).max(80)),
});

/** Start a team. Whoever starts it leads it and books its seats. */
export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema,
    route: "teams.create",
    limit: 5,
    maxBytes: 1024,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  if (!(await teamPlansOffered(userId)))
    return refuse(
      403,
      "team_plans_closed",
      "Team und Business sind noch nicht buchbar. Mit einem Einladungscode kannst du schon einem Team beitreten.",
    );
  const team = await createTeam(userId, guard.body.name);
  if (!team)
    return refuse(
      409,
      "in_team",
      "Du bist schon in einem Team. Zurzeit kann eine Person nur in einem Team sein.",
    );
  return json({ team }, 201);
}

/** Rename the team. */
export async function PATCH(request: Request) {
  const guard = await guardWrite(request, {
    schema,
    route: "teams.rename",
    limit: 10,
    maxBytes: 1024,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await managedTeam(userId);
  if (!found.ok) return found.response;
  await renameTeam(userId, found.team.id, guard.body.name);
  return json({ renamed: true });
}

/** End the team with everything in it: the lead only, and only without a running subscription. */
export async function DELETE(request: Request) {
  const guard = await guardAction(request, {
    route: "teams.dissolve",
    limit: 5,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await callersTeam(userId);
  if (!found.ok) return found.response;
  if (found.team.me.role !== "owner")
    return refuse(
      403,
      "lead_only",
      "Auflösen kann das Team nur, wer es leitet.",
    );
  if (
    found.team.subscriptionLive ||
    !(await dissolveTeam(userId, found.team.id))
  )
    return refuse(
      409,
      "subscription_live",
      "Das Abo des Teams läuft noch. Kündige es zuerst; auflösen kannst du das Team, sobald es beendet ist.",
    );
  return json({ dissolved: true });
}
