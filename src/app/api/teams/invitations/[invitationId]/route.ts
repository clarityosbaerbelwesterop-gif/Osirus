import { z } from "zod";
import { guardAction, json } from "@/lib/product/api";
import { managedTeam, refuse } from "@/lib/teams/api";
import { withdrawInvitation } from "@/lib/teams/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Withdraw an invitation nobody has accepted yet; its link stops working. */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ invitationId: string }> },
) {
  const guard = await guardAction(request, {
    route: "teams.invite.withdraw",
    limit: 30,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const id = z
    .string()
    .uuid()
    .safeParse((await params).invitationId);
  const found = await managedTeam(userId);
  if (!found.ok) return found.response;
  if (
    !id.success ||
    !(await withdrawInvitation(userId, found.team.id, id.data))
  )
    return refuse(
      404,
      "not_found",
      "Diese Einladung ist nicht mehr offen: Sie wurde angenommen oder schon zurückgezogen.",
    );
  return json({ withdrawn: true });
}
