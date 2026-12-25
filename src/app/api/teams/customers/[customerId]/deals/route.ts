import { isUuid } from "@/lib/gateway/threads";
import { guardWrite, json } from "@/lib/product/api";
import { workingTeam } from "@/lib/teams/api";
import { CUSTOMER_REFUSED } from "@/lib/teams/customer-api";
import { createDealSchema } from "@/lib/teams/customer-input";
import { createDeal } from "@/lib/teams/deals";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ customerId: string }> };

/** Start an offer or an order with a customer. */
export async function POST(request: Request, { params }: Context) {
  const guard = await guardWrite(request, {
    schema: createDealSchema,
    route: "teams.deal.create",
    limit: 60,
    maxBytes: 8_000,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await workingTeam(userId);
  if (!found.ok) return found.response;
  const { customerId } = await params;
  if (!isUuid(customerId)) return CUSTOMER_REFUSED.no_customer();
  const created = await createDeal(
    userId,
    found.team.id,
    customerId,
    guard.body,
  );
  if ("refused" in created) return CUSTOMER_REFUSED[created.refused]();
  return json({ deal: { id: created.id } }, 201);
}
