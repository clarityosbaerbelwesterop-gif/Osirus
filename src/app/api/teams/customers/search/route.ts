import { guardWrite, json } from "@/lib/product/api";
import { callersTeam } from "@/lib/teams/api";
import { listCustomersSchema } from "@/lib/teams/customer-input";
import { listCustomers } from "@/lib/teams/customers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * A page of the list. It only reads, and is a POST all the same: names and
 * e-mail addresses of customers do not belong into the address of a request,
 * where every log on the way would keep them.
 */
export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema: listCustomersSchema,
    route: "teams.customer.search",
    limit: 180,
    maxBytes: 8_000,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await callersTeam(userId);
  if (!found.ok) return found.response;
  return json(await listCustomers(userId, found.team.id, guard.body));
}
