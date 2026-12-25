import type { TestDatabase, TestIdentity } from "./pglite";
import { storeSubscription } from "./team-hub";

// Customers, contacts, deals and entries as a member writes them: every
// statement runs as that person, behind the policies of migration 052.

type Row = Record<string, unknown>;

async function insert(
  db: TestDatabase,
  by: TestIdentity,
  table: string,
  row: Row,
): Promise<string> {
  const columns = Object.keys(row);
  const [created] = await db.queryAs<{ id: string }>(
    by.userId,
    `insert into osirus.${table} (${columns.join(", ")})
     values (${columns.map((_, index) => `$${index + 1}`).join(", ")})
     returning id`,
    Object.values(row),
  );
  return created!.id;
}

export const addCustomer = (
  db: TestDatabase,
  by: TestIdentity,
  teamId: string,
  row: Row = {},
) =>
  insert(db, by, "team_customers", {
    team_id: teamId,
    created_by: by.userId,
    kind: "company",
    name: "Muster GmbH",
    ...row,
  });

export const addContact = (
  db: TestDatabase,
  by: TestIdentity,
  teamId: string,
  customerId: string,
  row: Row = {},
) =>
  insert(db, by, "team_contacts", {
    team_id: teamId,
    customer_id: customerId,
    created_by: by.userId,
    name: "Anna Weber",
    ...row,
  });

export const addDeal = (
  db: TestDatabase,
  by: TestIdentity,
  teamId: string,
  customerId: string,
  row: Row = {},
) =>
  insert(db, by, "team_deals", {
    team_id: teamId,
    customer_id: customerId,
    created_by: by.userId,
    title: "Dachsanierung",
    ...row,
  });

export const addEntry = (
  db: TestDatabase,
  by: TestIdentity,
  teamId: string,
  customerId: string,
  row: Row = {},
) =>
  insert(db, by, "team_customer_events", {
    team_id: teamId,
    customer_id: customerId,
    actor_id: by.userId,
    kind: "note",
    body: "Will im Januar ein Angebot.",
    ...row,
  });

export const addTask = (
  db: TestDatabase,
  by: TestIdentity,
  teamId: string,
  row: Row = {},
) =>
  insert(db, by, "team_tasks", {
    team_id: teamId,
    created_by: by.userId,
    title: "Angebot schreiben",
    ...row,
  });

/** A customer's history as the database keeps it, oldest first. */
export const entriesOf = (db: TestDatabase, customerId: string) =>
  db.raw<{
    id: string;
    kind: string;
    actor_id: string | null;
    contact_id: string | null;
    deal_id: string | null;
    from_user: string | null;
    to_user: string | null;
    from_value: string | null;
    to_value: string | null;
    fields: string[] | null;
    body: string | null;
  }>(
    `select id, kind, actor_id, contact_id, deal_id, from_user, to_user,
            from_value, to_value, fields, body
       from osirus.team_customer_events
      where customer_id = $1 order by position`,
    [customerId],
  );

const TABLES = [
  "team_customers",
  "team_contacts",
  "team_deals",
  "team_customer_events",
  "team_customer_imports",
  "team_tasks",
  "team_task_events",
] as const;

/** Everything a team has about customers, as one text to look for words in. */
export async function everythingOf(db: TestDatabase, teamId: string) {
  const parts: string[] = [];
  for (const table of TABLES) {
    const [row] = await db.raw<{ all: string | null }>(
      `select string_agg(to_jsonb(t)::text, E'\\n') as all
         from osirus.${table} t where t.team_id = $1`,
      [teamId],
    );
    parts.push(row?.all ?? "");
  }
  return parts.join("\n");
}

/** How many rows of the customer tables still name this team. */
export async function rowsOf(db: TestDatabase, teamId: string) {
  let rows = 0;
  for (const table of TABLES) {
    const [row] = await db.raw<{ n: number }>(
      `select count(*)::int as n from osirus.${table} where team_id = $1`,
      [teamId],
    );
    rows += row!.n;
  }
  return rows;
}

/** The plan is no longer paid for: the team rests, and stays readable. */
export async function endPlan(
  db: TestDatabase,
  lead: TestIdentity,
  status: "past_due" | "canceled" = "canceled",
) {
  const [subscription] = await db.raw<{ id: string }>(
    `select stripe_subscription_id as id
       from osirus.billing_subscriptions where user_id = $1`,
    [lead.userId],
  );
  await storeSubscription(db, lead.userId, { id: subscription!.id, status });
}
