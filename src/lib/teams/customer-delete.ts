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
  const [row] = await queryAs<{ deleted: boolean; known: boolean }>(
    userId,
    `with gone as (
       delete from osirus.${TABLE[what]}
        where id = $1::uuid and team_id = $2::uuid returning id
     )
     select exists (select 1 from gone) as deleted,
            -- As it was before this statement.
            exists (select 1 from osirus.${TABLE[what]}
                     where id = $1::uuid and team_id = $2::uuid) as known`,
    [id, teamId],
  );
  if (row?.deleted) return "deleted";
  return row?.known ? "not_yours" : "missing";
}
