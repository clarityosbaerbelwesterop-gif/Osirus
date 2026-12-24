import { z } from "zod";
import { env } from "@/lib/env";
import { mailConfigured } from "@/lib/mail/send";
import { guardWrite, json } from "@/lib/product/api";
import { loadProductSession } from "@/lib/product/session";
import { managedTeam, refuse } from "@/lib/teams/api";
import { sendInvitationMail } from "@/lib/teams/invite-mail";
import { createInvitation } from "@/lib/teams/store";
import { GIVEN_ROLES, teamNotice } from "@/lib/teams/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const schema = z.object({
  role: z.enum(GIVEN_ROLES).optional().default("member"),
  email: z
    .string()
    .trim()
    .max(254)
    .email()
    .optional()
    .or(z.literal("").transform(() => undefined)),
  /** Also send the link to that address. */
  sendMail: z.boolean().optional().default(false),
});

/**
 * Invite one person. The answer holds the link, once: the lead or an admin
 * passes it on themselves, and a mail goes out only when they ask for it.
 */
export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema,
    route: "teams.invite",
    limit: 20,
    maxBytes: 2048,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await managedTeam(userId);
  if (!found.ok) return found.response;
  const { team } = found;
  if (team.state !== "active")
    return refuse(
      409,
      "inactive",
      teamNotice(team) ?? "Dein Team ist gerade nicht aktiv.",
    );
  const full = () =>
    refuse(
      409,
      "full",
      `Alle ${team.seats} Plätze sind belegt. ${
        team.me.role === "owner"
          ? "Buche unter „Plan“ einen dazu, dann kannst du einladen."
          : "Wer das Team leitet, kann welche dazubuchen."
      }`,
    );
  if (team.members >= team.seats) return full();
  const email = guard.body.email ?? null;
  const created = await createInvitation(userId, team.id, {
    role: guard.body.role ?? "member",
    email,
  });
  // The last seat went while this was typed: the database says no.
  if (!created) return full();
  const base = env.OSIRUS_PUBLIC_URL ?? new URL(request.url).origin;
  const link = `${base}/einladung/${created.code}`;
  let mailed: boolean | null = null;
  if (guard.body.sendMail && email && mailConfigured()) {
    const session = await loadProductSession();
    mailed = await sendInvitationMail({
      to: email,
      link,
      teamName: team.name,
      invitedBy: session?.user.name ?? null,
    }).catch(() => false);
  }
  return json(
    { invitation: created.invitation, code: created.code, link, mailed },
    201,
  );
}
