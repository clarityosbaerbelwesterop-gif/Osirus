import { guardRead, json } from "@/lib/product/api";
import { callersTeam } from "@/lib/teams/api";
import { listDealsSchema } from "@/lib/teams/customer-input";
import { listDeals } from "@/lib/teams/deals";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** More deals of a phase than the overview shows: from the first one on, so
    nothing is missing when some have moved in the meantime. */
export async function GET(request: Request) {
  const guard = await guardRead({ route: "teams.deal.list", limit: 60 });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const { searchParams } = new URL(request.url);
  const asked = listDealsSchema.safeParse({
    phase: searchParams.get("phase"),
    mine: searchParams.get("mine"),
    limit: searchParams.get("limit"),
  });
  if (!asked.success) return json({ error: "invalid_request" }, 400);
  const found = await callersTeam(userId);
  if (!found.ok) return found.response;
  return json({ deals: await listDeals(userId, found.team.id, asked.data) });
}
