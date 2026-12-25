import { guardWrite, json } from "@/lib/product/api";
import { workingTeam } from "@/lib/teams/api";
import { CUSTOMER_REFUSED } from "@/lib/teams/customer-api";
import { createCustomerSchema } from "@/lib/teams/customer-input";
import { createCustomer } from "@/lib/teams/customers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Add a company or a private customer to the caller's team. */
export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema: createCustomerSchema,
    route: "teams.customer.create",
    limit: 60,
    maxBytes: 24_000,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await workingTeam(userId);
  if (!found.ok) return found.response;
  const created = await createCustomer(userId, found.team.id, guard.body);
  if ("refused" in created) return CUSTOMER_REFUSED[created.refused]();
  return json({ customer: { id: created.id } }, 201);
}
