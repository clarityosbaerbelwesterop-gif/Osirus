import { isUuid } from "@/lib/gateway/threads";
import { guardWrite, json } from "@/lib/product/api";
import { workingTeam } from "@/lib/teams/api";
import { CUSTOMER_REFUSED, deletion } from "@/lib/teams/customer-api";
import { changeCustomerSchema } from "@/lib/teams/customer-input";
import { changeCustomer } from "@/lib/teams/customers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ customerId: string }> };

/** Change what is known about a customer, their state or who looks after them. */
export async function PATCH(request: Request, { params }: Context) {
  const guard = await guardWrite(request, {
    schema: changeCustomerSchema,
    route: "teams.customer.change",
    limit: 60,
    maxBytes: 24_000,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await workingTeam(userId);
  if (!found.ok) return found.response;
  const { customerId } = await params;
  const changed = isUuid(customerId)
    ? await changeCustomer(userId, found.team.id, customerId, guard.body)
    : null;
  if (!changed) return CUSTOMER_REFUSED.no_customer();
  if ("refused" in changed) return CUSTOMER_REFUSED[changed.refused]();
  return json({ changed: true });
}

/** Delete a customer with contacts, deals and history. Their tasks stay. */
export async function DELETE(request: Request, { params }: Context) {
  return deletion(request, "customer", (await params).customerId);
}
