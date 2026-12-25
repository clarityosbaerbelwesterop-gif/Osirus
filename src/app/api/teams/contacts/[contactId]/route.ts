import { isUuid } from "@/lib/gateway/threads";
import { guardWrite, json } from "@/lib/product/api";
import { workingTeam } from "@/lib/teams/api";
import { changeContact } from "@/lib/teams/contacts";
import { CUSTOMER_REFUSED, deletion } from "@/lib/teams/customer-api";
import { changeContactSchema } from "@/lib/teams/customer-input";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ contactId: string }> };

export async function PATCH(request: Request, { params }: Context) {
  const guard = await guardWrite(request, {
    schema: changeContactSchema,
    route: "teams.contact.change",
    limit: 60,
    maxBytes: 24_000,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await workingTeam(userId);
  if (!found.ok) return found.response;
  const { contactId } = await params;
  const changed = isUuid(contactId)
    ? await changeContact(userId, found.team.id, contactId, guard.body)
    : null;
  if (!changed) return CUSTOMER_REFUSED.no_contact();
  if ("refused" in changed) return CUSTOMER_REFUSED[changed.refused]();
  return json({ changed: true });
}

/** Delete a person for good, with everything recorded about them. */
export async function DELETE(request: Request, { params }: Context) {
  return deletion(request, "contact", (await params).contactId);
}
