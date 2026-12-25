import { isUuid } from "@/lib/gateway/threads";
import { guardWrite, json } from "@/lib/product/api";
import { workingTeam } from "@/lib/teams/api";
import { CUSTOMER_REFUSED, deletion } from "@/lib/teams/customer-api";
import { changeDealSchema } from "@/lib/teams/customer-input";
import { changeDeal } from "@/lib/teams/deals";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ dealId: string }> };

/** Change a deal: its phase, its amount, the day, or who takes care of it. */
export async function PATCH(request: Request, { params }: Context) {
  const guard = await guardWrite(request, {
    schema: changeDealSchema,
    route: "teams.deal.change",
    limit: 60,
    maxBytes: 8_000,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await workingTeam(userId);
  if (!found.ok) return found.response;
  const { dealId } = await params;
  const changed = isUuid(dealId)
    ? await changeDeal(userId, found.team.id, dealId, guard.body)
    : null;
  if (!changed) return CUSTOMER_REFUSED.no_deal();
  if ("refused" in changed) return CUSTOMER_REFUSED[changed.refused]();
  return json({ changed: true });
}

export async function DELETE(request: Request, { params }: Context) {
  return deletion(request, "deal", (await params).dealId);
}
