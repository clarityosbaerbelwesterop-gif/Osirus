import { quotaMessageDe, serializeQuota } from "@/lib/billing/quota";
import { mayWork } from "@/lib/byok/carry-on";
import { modelAccessForUser } from "@/lib/gateway/access";
import { isUuid } from "@/lib/gateway/threads";
import { guardWrite, json } from "@/lib/product/api";
import { refuse, workingTeam } from "@/lib/teams/api";
import { CUSTOMER_REFUSED } from "@/lib/teams/customer-api";
import { helpWithCustomer, loadHelpWork } from "@/lib/teams/customer-help";
import { helpSchema } from "@/lib/teams/customer-input";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

/** Let the AI sum up a customer or draft an e-mail. Nothing is stored. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ customerId: string }> },
) {
  const guard = await guardWrite(request, {
    schema: helpSchema,
    route: "teams.customer.help",
    limit: 12,
  });
  if (!guard.ok) return guard.response;
  const { identity, body: ask } = guard;
  const found = await workingTeam(identity.userId);
  if (!found.ok) return found.response;
  const { customerId } = await params;
  const work = isUuid(customerId)
    ? await loadHelpWork(identity.userId, found.team, customerId)
    : null;
  if (!work) return CUSTOMER_REFUSED.no_customer();
  if (
    ask.kind === "email" &&
    ask.contactId &&
    !work.contacts.some((one) => one.id === ask.contactId)
  )
    return CUSTOMER_REFUSED.no_contact();

  const access = await modelAccessForUser(identity.userId);
  if (access.quota && !(await mayWork(identity, access))) {
    const { quota } = access;
    const noPlan = quota.reason === "no_subscription";
    return json(
      {
        error: noPlan ? "subscription_required" : "quota_exhausted",
        // German, with the refill time, like the chat.
        message: quotaMessageDe(quota),
        quota: serializeQuota(quota),
      },
      noPlan ? 402 : 429,
    );
  }
  const answer = await helpWithCustomer({
    identity,
    access,
    work,
    ask,
    signal: request.signal,
  });
  if ("text" in answer) return json({ text: answer.text });
  console.error("team.customer-help failed", answer.error);
  return refuse(
    503,
    "no_answer",
    "Die KI konnte gerade nicht antworten. Versuch es gleich noch einmal.",
  );
}
