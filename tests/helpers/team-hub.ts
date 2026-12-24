import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { TestDatabase, TestIdentity } from "./pglite";

// Shared arrangement for the tests of the team hub: people, a team, booked
// seats and invitations, written the way the product writes them.

export const sha256 = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");

/** A person with their own workspace, a name and an address. */
export async function seedPerson(
  db: TestDatabase,
  name: string,
): Promise<TestIdentity & { email: string }> {
  const identity = await db.seedTenant(name);
  const email = `${name.toLowerCase()}@firma.example`;
  await db.raw(
    "update osirus.users set display_name = $2, email = $3 where id = $1",
    [identity.userId, name, email],
  );
  return { ...identity, email };
}

/** What the Stripe webhook stores for a subscription. */
export async function storeSubscription(
  db: TestDatabase,
  userId: string,
  input: {
    id?: string;
    plan?: string | null;
    seats?: number;
    status?: string;
    cancelAtPeriodEnd?: boolean;
  } = {},
): Promise<string> {
  const id = input.id ?? `sub_${randomUUID().slice(0, 8)}`;
  await db.querySystem(
    `insert into osirus.billing_customers (user_id, stripe_customer_id)
     values ($1, $2) on conflict do nothing`,
    [userId, `cus_${userId.slice(0, 8)}`],
  );
  await db.querySystem(
    `insert into osirus.billing_subscriptions
       (stripe_subscription_id, user_id, stripe_customer_id, plan, status,
        quantity, current_period_end, cancel_at_period_end)
     values ($1, $2, $3, $4, $5, $6, now() + interval '20 days', $7)
     on conflict (stripe_subscription_id) do update
       set plan = excluded.plan, status = excluded.status,
           quantity = excluded.quantity,
           cancel_at_period_end = excluded.cancel_at_period_end,
           updated_at = now()`,
    [
      id,
      userId,
      `cus_${userId.slice(0, 8)}`,
      input.plan === undefined ? "team" : input.plan,
      input.status ?? "active",
      input.seats ?? 2,
      input.cancelAtPeriodEnd ?? false,
    ],
  );
  return id;
}

/** Start a team as this person does; with seats, as after a paid checkout. */
export async function startTeam(
  db: TestDatabase,
  owner: TestIdentity,
  input: { name?: string; plan?: string; seats?: number } = {},
): Promise<string> {
  const [team] = await db.queryAs<{ id: string }>(
    owner.userId,
    "insert into osirus.teams (name, owner_id) values ($1, $2) returning id",
    [input.name ?? "Muster GmbH", owner.userId],
  );
  if (input.seats)
    await storeSubscription(db, owner.userId, {
      plan: input.plan ?? "team",
      seats: input.seats,
    });
  return team!.id;
}

/** An invitation as an admin makes it; returns the code's hash. */
export async function invite(
  db: TestDatabase,
  admin: TestIdentity,
  teamId: string,
  input: { role?: "admin" | "member"; email?: string } = {},
): Promise<{ id: string; codeHash: string }> {
  const codeHash = sha256(randomBytes(8).toString("hex"));
  const [row] = await db.queryAs<{ id: string }>(
    admin.userId,
    `insert into osirus.team_invitations
       (team_id, code_hash, role, email, invited_by, expires_at)
     values ($1, $2, $3, $4, $5, now() + interval '7 days') returning id`,
    [
      teamId,
      codeHash,
      input.role ?? "member",
      input.email ?? null,
      admin.userId,
    ],
  );
  return { id: row!.id, codeHash };
}

export async function join(
  db: TestDatabase,
  person: TestIdentity,
  codeHash: string,
): Promise<string> {
  const [row] = await db.queryAs<{ outcome: string }>(
    person.userId,
    "select outcome from osirus.join_team($1)",
    [codeHash],
  );
  return row!.outcome;
}

/** Invite and join in one step, for tests about what comes after. */
export async function addMember(
  db: TestDatabase,
  admin: TestIdentity,
  teamId: string,
  person: TestIdentity,
  role: "admin" | "member" = "member",
): Promise<void> {
  const { codeHash } = await invite(db, admin, teamId, { role });
  const outcome = await join(db, person, codeHash);
  if (outcome !== "joined") throw new Error(`could not join: ${outcome}`);
}

/** A paid team with a lead, an admin and a member, and someone outside. */
export async function fullTeam(db: TestDatabase, label: string, seats = 5) {
  const lead = await seedPerson(db, `Lea${label}`);
  const admin = await seedPerson(db, `Adam${label}`);
  const member = await seedPerson(db, `Mia${label}`);
  const stranger = await seedPerson(db, `Sven${label}`);
  const teamId = await startTeam(db, lead, { seats });
  await addMember(db, lead, teamId, admin, "admin");
  await addMember(db, admin, teamId, member);
  return { lead, admin, member, stranger, teamId };
}

export async function teamRow(db: TestDatabase, teamId: string) {
  const [row] = await db.raw<{
    plan: string | null;
    seats: number;
    state: string;
    subscription_live: boolean;
    cancel_at_period_end: boolean;
  }>(
    `select plan, seats, state, subscription_live, cancel_at_period_end
       from osirus.teams where id = $1`,
    [teamId],
  );
  return row!;
}
