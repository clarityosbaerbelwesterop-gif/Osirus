import "server-only";

// Why the database did not take something about a customer. The policies and
// foreign keys of migration 052 decide; this gives their answer a name that
// the routes can put into words.

export type Refusal =
  | "no_seat"
  | "no_member"
  | "no_customer"
  | "no_contact"
  | "no_deal"
  | "invalid";

const MISSING: Record<string, Refusal> = {
  team_customers_owner_fkey: "no_member",
  team_deals_owner_fkey: "no_member",
  team_contacts_customer_fkey: "no_customer",
  team_deals_customer_fkey: "no_customer",
  team_customer_events_customer_fkey: "no_customer",
  team_deals_contact_fkey: "no_contact",
  team_customer_events_contact_fkey: "no_contact",
};

export function refusalOf(error: unknown): Refusal | null {
  const { code, constraint } = (error ?? {}) as {
    code?: string;
    constraint?: string;
  };
  if (code === "42501") return "no_seat";
  if (code === "23503") return MISSING[constraint ?? ""] ?? null;
  // A private customer's website, a company's job title.
  if (code === "23514") return "invalid";
  return null;
}

/** Do it, or say why the database refused; anything else is a failure. */
export async function unlessRefused<T>(
  work: Promise<T>,
): Promise<T | { refused: Refusal }> {
  try {
    return await work;
  } catch (error) {
    const refused = refusalOf(error);
    if (!refused) throw error;
    return { refused };
  }
}

/**
 * The columns a change names, for an UPDATE: `name = $3, owner_id = $4::uuid`
 * with their values. What the change does not name stays as it is, so two
 * people can correct the same customer at once.
 */
export function assignments<K extends string>(
  columns: Record<K, string>,
  change: Partial<Record<K, unknown>>,
  from: number,
) {
  const named = (Object.keys(columns) as K[]).filter(
    (key) => change[key] !== undefined,
  );
  return {
    sql: named
      .map((key, index) => columns[key].replace("?", `$${from + index}`))
      .join(", "),
    values: named.map((key) => change[key] ?? null),
  };
}
