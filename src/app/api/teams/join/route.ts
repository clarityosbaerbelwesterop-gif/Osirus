import { z } from "zod";
import { guardWrite, json } from "@/lib/product/api";
import { loadProductSession } from "@/lib/product/session";
import { refuse } from "@/lib/teams/api";
import { notifyMember } from "@/lib/teams/notify";
import { joinTeam, listMembers, teamOf } from "@/lib/teams/store";
import { JOIN_MESSAGE } from "@/lib/teams/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const schema = z.object({ code: z.string().min(4).max(80) });

/** Accept an invitation. */
export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema,
    route: "teams.join",
    limit: 10,
    maxBytes: 1024,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const outcome = await joinTeam(userId, guard.body.code);
  if (outcome === "joined") {
    // Whoever leads the team learns who came. The seat is taken whether or
    // not this message can be written.
    try {
      const [team, session] = await Promise.all([
        teamOf(userId),
        loadProductSession(),
      ]);
      const lead = team
        ? (await listMembers(userId, team.id)).find(
            (member) => member.role === "owner",
          )
        : null;
      if (team && lead)
        await notifyMember(lead.userId, {
          kind: "team_member",
          title: `${session?.user.name?.trim() || session?.user.email || "Jemand"} ist deinem Team beigetreten`,
          body: `${team.name}: ${team.members} von ${team.seats} Plätzen sind belegt.`,
          dedupeKey: `team:joined:${team.id}:${userId}:${Date.now()}`,
        });
    } catch (error) {
      console.warn(
        "teams.join notice failed",
        error instanceof Error ? error.name : "unknown",
      );
    }
    return json({ joined: true });
  }
  // Someone who opens their link twice is simply in the team.
  if (outcome === "already_member") return json({ joined: true });
  const known = outcome === "open" ? "invalid" : outcome;
  return refuse(known === "invalid" ? 404 : 409, known, JOIN_MESSAGE[known]);
}
