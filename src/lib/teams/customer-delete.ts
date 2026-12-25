import "server-only";
import { queryAs } from "../db/client";

const TABLE = {
  customer: "team_customers",
  contact: "team_contacts",
  deal: "team_deals",
  entry: "team_customer_events",
} as const;

/**
 * Delete a customer (with contacts, deals and history; tasks stay), a contact
 * (with everything recorded about them), a deal or an entry of the history.
 * The policies of migration 052 decide who may: admins, whoever wrote an
 * entry, and whoever created something nobody else has worked on.
 */
export async function deleteCustomerData(
  userId: string,
  teamId: string,
  what: keyof typeof TABLE,
  id: string,
): Promise<"deleted" | "missing" | "not_yours"> {
  const it = `from osirus.${TABLE[what]}
               where id = $1::uuid and team_id = $2::uuid`;
  const [gone] = await queryAs(userId, `delete ${it} returning id`, [
    id,
    teamId,
  ]);
  if (gone) return "deleted";
  // Asked afterwards: somebody else may have deleted it at the same moment.
  const [left] = await queryAs(userId, `select id ${it}`, [id, teamId]);
  return left ? "not_yours" : "missing";
}
