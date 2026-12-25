import "server-only";
import { isUuid } from "../gateway/threads";
import { guardAction, json } from "../product/api";
import { callersTeam, refuse, TASK_REFUSED } from "./api";
import { deleteCustomerData } from "./customer-delete";
import type { Refusal } from "./customer-refusal";

// Shared by the routes about customers: what they answer when something is
// not there (any more) or not allowed.

/** The database refused something: worded for the person. */
export const CUSTOMER_REFUSED: Record<Refusal, () => Response> = {
  ...TASK_REFUSED,
  no_contact: () =>
    refuse(404, "not_found", "Diesen Kontakt gibt es nicht mehr."),
  invalid: () => json({ error: "invalid_request" }, 400),
};

const MISSING = {
  customer: CUSTOMER_REFUSED.no_customer,
  contact: CUSTOMER_REFUSED.no_contact,
  deal: CUSTOMER_REFUSED.no_deal,
  entry: () => refuse(404, "not_found", "Diesen Eintrag gibt es nicht mehr."),
} as const;

/** DELETE for a customer, a contact, a deal or an entry of the history. */
export async function deletion(
  request: Request,
  what: keyof typeof MISSING,
  id: string,
) {
  const guard = await guardAction(request, {
    route: `teams.${what}.delete`,
    limit: 60,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  // Not only while the team is paid for: whoever asks to be forgotten must
  // not have to wait for that.
  const found = await callersTeam(userId);
  if (!found.ok) return found.response;
  if (!isUuid(id)) return MISSING[what]();
  const outcome = await deleteCustomerData(userId, found.team.id, what, id);
  if (outcome === "missing") return MISSING[what]();
  if (outcome === "not_yours")
    return refuse(
      403,
      "not_yours",
      what === "entry"
        ? "Löschen kann einen Eintrag, wer ihn geschrieben hat, oder die Leitung und Verwaltung des Teams."
        : "Das können nur Leitung und Verwaltung des Teams löschen, denn andere haben daran mitgearbeitet.",
    );
  return json({ deleted: true });
}
