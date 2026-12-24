import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { AcceptInvitation } from "@/components/team/accept-invitation";
import { TeamFrame } from "@/components/team/team-frame";
import { TeamStart } from "@/components/team/team-start";
import { requireProductSession } from "@/lib/product/session";
import { teamPlansOffered } from "@/lib/teams/order";
import { previewInvitation, teamOf } from "@/lib/teams/store";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Team" };

/**
 * The team hub. Without a team: what it is, and the way in. With ?code= an
 * invitation is shown first; opening the link never joins by itself.
 */
export default async function TeamPage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string | string[] }>;
}) {
  const { identity } = await requireProductSession();
  const { userId } = identity;
  const { code } = await searchParams;
  const given = typeof code === "string" ? code.slice(0, 300) : null;
  const [team, offered, preview] = await Promise.all([
    teamOf(userId),
    teamPlansOffered(userId),
    given === null ? null : previewInvitation(userId, given),
  ]);
  const invitation =
    given !== null && preview ? (
      <AcceptInvitation code={given} preview={preview} />
    ) : null;
  if (!team) return <TeamStart offered={offered} invitation={invitation} />;
  if (!invitation) redirect("/app/team/members" as Route);
  return <TeamFrame team={team}>{invitation}</TeamFrame>;
}
