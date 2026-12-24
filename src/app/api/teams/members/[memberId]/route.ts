import { z } from "zod";
import { guardAction, guardWrite, json } from "@/lib/product/api";
import { ADMINS_ONLY, callersTeam, refuse } from "@/lib/teams/api";
import { notifyMember } from "@/lib/teams/notify";
import {
  listMembers,
  removeMember,
  setJobTitle,
  setMemberRole,
} from "@/lib/teams/store";
import { canManage, GIVEN_ROLES } from "@/lib/teams/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ memberId: string }> };

const NOT_HERE = () =>
  refuse(404, "not_found", "Diese Person ist nicht mehr in deinem Team.");

const schema = z
  .object({
    role: z.enum(GIVEN_ROLES).optional(),
    jobTitle: z
      .string()
      .transform((value) => value.replace(/\s+/g, " ").trim())
      .pipe(z.string().max(80))
      .nullable()
      .optional(),
  })
  .refine((value) => value.role !== undefined || value.jobTitle !== undefined);

/** Change a member's role (admins) or job title (admins, and one's own). */
export async function PATCH(request: Request, { params }: Context) {
  const guard = await guardWrite(request, {
    schema,
    route: "teams.member.update",
    limit: 30,
    maxBytes: 1024,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await callersTeam(userId);
  if (!found.ok) return found.response;
  const { team } = found;
  const memberId = z
    .string()
    .uuid()
    .safeParse((await params).memberId);
  if (!memberId.success) return NOT_HERE();
  const { role, jobTitle } = guard.body;
  const admin = canManage(team.me.role);
  if (role !== undefined && !admin) return ADMINS_ONLY();
  if (memberId.data !== userId && !admin) return ADMINS_ONLY();
  const member = (await listMembers(userId, team.id)).find(
    (one) => one.userId === memberId.data,
  );
  if (!member) return NOT_HERE();
  if (role !== undefined && member.role === "owner")
    return refuse(
      409,
      "lead_stays",
      "Die Leitung des Teams kann ihre Rolle nicht abgeben.",
    );
  if (role !== undefined && role !== member.role)
    await setMemberRole(userId, team.id, memberId.data, role);
  if (jobTitle !== undefined)
    await setJobTitle(userId, team.id, memberId.data, jobTitle || null);
  return json({ updated: true });
}

/** Remove a member (admins) or leave (one's own id). Never the lead. */
export async function DELETE(request: Request, { params }: Context) {
  const guard = await guardAction(request, {
    route: "teams.member.remove",
    limit: 20,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await callersTeam(userId);
  if (!found.ok) return found.response;
  const { team } = found;
  const memberId = z
    .string()
    .uuid()
    .safeParse((await params).memberId);
  if (!memberId.success) return NOT_HERE();
  const leaving = memberId.data === userId;
  if (leaving && team.me.role === "owner")
    return refuse(
      409,
      "lead_stays",
      "Du leitest dieses Team und kannst es nicht verlassen. Du kannst es unter „Plan“ auflösen.",
    );
  if (!leaving && !canManage(team.me.role)) return ADMINS_ONLY();
  const members = await listMembers(userId, team.id);
  const member = members.find((one) => one.userId === memberId.data);
  if (!member) return NOT_HERE();
  if (member.role === "owner")
    return refuse(
      409,
      "lead_stays",
      "Die Leitung des Teams kann nicht entfernt werden.",
    );
  if (!(await removeMember(userId, team.id, memberId.data))) return NOT_HERE();
  // The other side learns of it; the change stands either way.
  const lead = members.find((one) => one.role === "owner");
  const notice = leaving
    ? lead && {
        to: lead.userId,
        title: `${member.name} hat dein Team verlassen`,
        body: `In „${team.name}“ ist wieder ein Platz frei.`,
      }
    : {
        to: member.userId,
        title: `Du bist nicht mehr im Team „${team.name}“`,
        body: "Deine eigenen Chats, Bots und Projekte bleiben, wie sie sind.",
      };
  if (notice)
    await notifyMember(notice.to, {
      kind: "team_member",
      title: notice.title,
      body: notice.body,
      dedupeKey: `team:left:${team.id}:${member.userId}:${Date.now()}`,
    }).catch(() => false);
  return json({ removed: true });
}
