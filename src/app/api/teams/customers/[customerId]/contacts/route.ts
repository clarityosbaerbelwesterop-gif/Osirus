import { isUuid } from "@/lib/gateway/threads";
import { guardWrite, json } from "@/lib/product/api";
import { workingTeam } from "@/lib/teams/api";
import { createContact } from "@/lib/teams/contacts";
import { CUSTOMER_REFUSED } from "@/lib/teams/customer-api";
import { createContactSchema } from "@/lib/teams/customer-input";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ customerId: string }> };

/** Add somebody who is to be reached at a company. */
export async function POST(request: Request, { params }: Context) {
  const guard = await guardWrite(request, {
    schema: createContactSchema,
    route: "teams.contact.create",
    limit: 60,
    maxBytes: 24_000,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await workingTeam(userId);
  if (!found.ok) return found.response;
  const { customerId } = await params;
  const created = isUuid(customerId)
    ? await createContact(userId, found.team.id, customerId, guard.body)
    : null;
  if (!created) return CUSTOMER_REFUSED.no_customer();
  if ("refused" in created) return CUSTOMER_REFUSED[created.refused]();
  return json({ contact: { id: created.id } }, 201);
}
