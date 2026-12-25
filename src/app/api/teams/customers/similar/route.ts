import { guardWrite, json } from "@/lib/product/api";
import { callersTeam } from "@/lib/teams/api";
import { similarCustomersSchema } from "@/lib/teams/customer-input";
import { similarCustomers } from "@/lib/teams/customers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Is this customer there already? A hint while typing, never a refusal. */
export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema: similarCustomersSchema,
    route: "teams.customer.similar",
    limit: 120,
    maxBytes: 8_000,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await callersTeam(userId);
  if (!found.ok) return found.response;
  return json({
    similar: await similarCustomers(userId, found.team.id, guard.body),
  });
}
