import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs script without type declarations
import { splitSqlStatements } from "../scripts/lib/sql-statements.mjs";
import { MIN_TEAM_SEATS } from "../src/lib/billing/config";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";
import {
  addMember,
  invite,
  join,
  seedPerson,
  sha256,
  startTeam,
  storeSubscription,
  teamRow,
} from "./helpers/team-hub";

// The rules of a team as the database enforces them (migration 050), below
// every route and screen: who reads, who changes whom, one seat per person,
// one use per invitation, and a plan that follows the subscription.

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
}, 120000);

afterAll(async () => {
  await db.close();
});

/** A paid team with a lead, an admin and a member, and someone outside. */
async function fullTeam(label: string, seats = 5) {
  const lead = await seedPerson(db, `Lea${label}`);
  const admin = await seedPerson(db, `Adam${label}`);
  const member = await seedPerson(db, `Mia${label}`);
  const stranger = await seedPerson(db, `Sven${label}`);
  const teamId = await startTeam(db, lead, { seats });
  await addMember(db, lead, teamId, admin, "admin");
  await addMember(db, admin, teamId, member);
  return { lead, admin, member, stranger, teamId };
}

const roles = async (teamId: string) =>
  Object.fromEntries(
    (
      await db.raw<{ user_id: string; role: string }>(
        "select user_id, role from osirus.team_members where team_id = $1",
        [teamId],
      )
    ).map((row) => [row.user_id, row.role]),
  );

describe("who reads a team", () => {
  it("shows a stranger nothing of the team, its members or its invitations", async () => {
    const { lead, stranger, teamId } = await fullTeam("Read");
    await invite(db, lead, teamId, { email: "neu@firma.example" });

    for (const sql of [
      "select id from osirus.teams where id = $1",
      "select user_id from osirus.team_members where team_id = $1",
      "select id from osirus.team_invitations where team_id = $1",
      "select user_id from osirus.team_roster($1)",
    ])
      expect(await db.queryAs(stranger.userId, sql, [teamId]), sql).toEqual([]);
  });

  it("shows a member the team and everyone's name, but addresses to admins only", async () => {
    const { lead, admin, member, teamId } = await fullTeam("Names");

    const asMember = await db.queryAs<{
      display_name: string;
      email: string | null;
      user_id: string;
      seated: boolean;
    }>(member.userId, "select * from osirus.team_roster($1)", [teamId]);
    const asAdmin = await db.queryAs<{ email: string | null }>(
      admin.userId,
      "select * from osirus.team_roster($1)",
      [teamId],
    );

    expect(asMember.map((row) => row.display_name)).toEqual([
      "LeaNames",
      "AdamNames",
      "MiaNames",
    ]);
    expect(asMember.every((row) => row.seated)).toBe(true);
    expect(asMember.map((row) => row.email)).toEqual([
      null,
      null,
      member.email,
    ]);
    expect(asAdmin.map((row) => row.email)).toEqual([
      lead.email,
      admin.email,
      member.email,
    ]);
  });

  it("shows open invitations to admins and not to members", async () => {
    const { admin, member, teamId } = await fullTeam("Invites");
    await invite(db, admin, teamId);

    const count = (person: TestIdentity) =>
      db
        .queryAs<{ id: string }>(
          person.userId,
          `select id from osirus.team_invitations
            where team_id = $1 and accepted_at is null`,
          [teamId],
        )
        .then((rows) => rows.length);

    expect(await count(admin)).toBe(1);
    expect(await count(member)).toBe(0);
  });

  it("keeps everything a person has outside the team private to them", async () => {
    const { lead, member } = await fullTeam("Private");
    const { runId } = await db.seedRun(member);

    const seenByLead = await db.queryAs(
      lead.userId,
      "select id from osirus.runs where id = $1",
      [runId],
    );

    expect(seenByLead).toEqual([]);
  });
});

describe("who changes members", () => {
  it("lets an admin change a role and refuses a member who tries", async () => {
    const { admin, member, teamId } = await fullTeam("Roles");

    await expect(
      db.queryAs(
        member.userId,
        "update osirus.team_members set role = 'admin' where team_id = $1 and user_id = $2",
        [teamId, member.userId],
      ),
    ).rejects.toThrow(/only an admin/);
    const byMember = await db.queryAs(
      member.userId,
      "update osirus.team_members set role = 'member' where team_id = $1 and user_id = $2 returning user_id",
      [teamId, admin.userId],
    );
    expect(byMember).toEqual([]);

    await db.queryAs(
      admin.userId,
      "update osirus.team_members set role = 'admin' where team_id = $1 and user_id = $2",
      [teamId, member.userId],
    );
    expect((await roles(teamId))[member.userId]).toBe("admin");
  });

  it("never changes or removes the person who leads the team", async () => {
    const { lead, admin, teamId } = await fullTeam("Lead");

    for (const person of [admin, lead]) {
      await expect(
        db.queryAs(
          person.userId,
          "update osirus.team_members set role = 'member' where team_id = $1 and user_id = $2",
          [teamId, lead.userId],
        ),
      ).rejects.toThrow(/lead of a team/);
      const removed = await db.queryAs(
        person.userId,
        "delete from osirus.team_members where team_id = $1 and user_id = $2 returning user_id",
        [teamId, lead.userId],
      );
      expect(removed).toEqual([]);
    }
    await expect(
      db.queryAs(
        admin.userId,
        "update osirus.team_members set role = 'owner' where team_id = $1 and user_id = $2",
        [teamId, admin.userId],
      ),
    ).rejects.toThrow(/lead of a team/);
    expect((await roles(teamId))[lead.userId]).toBe("owner");
  });

  it("lets a member leave and set their own job title, nobody else's", async () => {
    const { admin, member, teamId } = await fullTeam("Self");

    await db.queryAs(
      member.userId,
      "update osirus.team_members set job_title = 'Einkauf' where user_id = $1",
      [member.userId],
    );
    const others = await db.queryAs(
      member.userId,
      "update osirus.team_members set job_title = 'Praktikum' where user_id = $1 returning user_id",
      [admin.userId],
    );
    const removedOther = await db.queryAs(
      member.userId,
      "delete from osirus.team_members where user_id = $1 returning user_id",
      [admin.userId],
    );
    const [title] = await db.raw<{ job_title: string }>(
      "select job_title from osirus.team_members where user_id = $1",
      [member.userId],
    );
    const left = await db.queryAs(
      member.userId,
      "delete from osirus.team_members where user_id = $1 returning user_id",
      [member.userId],
    );

    expect(others).toEqual([]);
    expect(removedOther).toEqual([]);
    expect(title!.job_title).toBe("Einkauf");
    expect(left).toHaveLength(1);
    expect(await roles(teamId)).not.toHaveProperty(member.userId);
  });

  it("gives nobody a way to write a member, a plan or seats directly", async () => {
    const { lead, stranger, teamId } = await fullTeam("Direct");

    for (const [sql, params] of [
      [
        "insert into osirus.team_members (team_id, user_id, role) values ($1, $2, 'member')",
        [teamId, stranger.userId],
      ],
      ["update osirus.teams set seats = 100 where id = $1", [teamId]],
      ["update osirus.teams set state = 'active' where id = $1", [teamId]],
      ["update osirus.teams set plan = 'business' where id = $1", [teamId]],
      ["update osirus.teams set complimentary = true where id = $1", [teamId]],
      [
        "update osirus.teams set owner_id = $2 where id = $1",
        [teamId, stranger.userId],
      ],
      [
        "update osirus.team_invitations set expires_at = now() + interval '1 year' where team_id = $1",
        [teamId],
      ],
    ] as const) {
      await expect(
        db.queryAs(lead.userId, sql, [...params]),
        sql,
      ).rejects.toThrow(/permission denied/);
      await expect(db.querySystem(sql, [...params]), sql).rejects.toThrow(
        /permission denied/,
      );
    }
    await expect(
      db.queryAs(lead.userId, "select osirus.open_team_for_operator($1)", [
        lead.userId,
      ]),
    ).rejects.toThrow(/system caller only/);
  });

  it("lets only admins rename the team", async () => {
    const { admin, member, teamId } = await fullTeam("Rename");
    const rename = (person: TestIdentity, name: string) =>
      db.queryAs(
        person.userId,
        "update osirus.teams set name = $2 where id = $1 returning id",
        [teamId, name],
      );

    expect(await rename(member, "Meins")).toEqual([]);
    expect(await rename(admin, "Muster & Söhne")).toHaveLength(1);
  });
});

describe("invitations", () => {
  it("work once, for the first person who uses them", async () => {
    const { lead, stranger, teamId } = await fullTeam("Once");
    const second = await seedPerson(db, "SecondOnce");
    const { id, codeHash } = await invite(db, lead, teamId, {
      email: "neu@firma.example",
    });

    expect(await join(db, stranger, codeHash)).toBe("joined");
    expect(await join(db, second, codeHash)).toBe("used");
    // The person who used it reads that they are in, not an error.
    expect(await join(db, stranger, codeHash)).toBe("already_member");

    const [row] = await db.raw<{
      email: string | null;
      accepted_by: string;
    }>("select email, accepted_by from osirus.team_invitations where id = $1", [
      id,
    ]);
    // The address was a note for the open invitation; it is gone.
    expect(row).toEqual({ email: null, accepted_by: stranger.userId });
    expect(Object.keys(await roles(teamId))).not.toContain(second.userId);
  });

  it("refuse a wrong code and one that has run out", async () => {
    const { lead, stranger, teamId } = await fullTeam("Expiry");
    const { id, codeHash } = await invite(db, lead, teamId);
    await db.raw(
      `update osirus.team_invitations
          set created_at = now() - interval '8 days',
              expires_at = now() - interval '1 day' where id = $1`,
      [id],
    );

    expect(await join(db, stranger, sha256("falsch"))).toBe("invalid");
    expect(await join(db, stranger, codeHash)).toBe("expired");
    expect(await roles(teamId)).not.toHaveProperty(stranger.userId);
  });

  it("stop at the last seat, also when two people take it at once", async () => {
    const lead = await seedPerson(db, "LeaSeats");
    const first = await seedPerson(db, "ErsteSeats");
    const second = await seedPerson(db, "ZweiteSeats");
    const teamId = await startTeam(db, lead, { seats: 2 });
    const a = await invite(db, lead, teamId);
    const b = await invite(db, lead, teamId);

    const outcomes = await Promise.all([
      join(db, first, a.codeHash),
      join(db, second, b.codeHash),
    ]);

    expect(outcomes.sort()).toEqual(["full", "joined"]);
    expect(Object.keys(await roles(teamId))).toHaveLength(2);
    // Nobody is invited to a seat that does not exist.
    await expect(invite(db, lead, teamId)).rejects.toThrow(
      /row-level security/,
    );
  });

  it("come from admins only, and only as admin or member", async () => {
    const { admin, member, stranger, teamId } = await fullTeam("From");

    await expect(invite(db, member, teamId)).rejects.toThrow(
      /row-level security/,
    );
    await expect(invite(db, stranger, teamId)).rejects.toThrow(
      /row-level security/,
    );
    await expect(
      invite(db, admin, teamId, { role: "owner" as never }),
    ).rejects.toThrow(/team_invitations_role_check/);
    // In somebody else's name.
    await expect(
      db.queryAs(
        admin.userId,
        `insert into osirus.team_invitations (team_id, code_hash, role, invited_by, expires_at)
         values ($1, $2, 'member', $3, now() + interval '7 days')`,
        [teamId, sha256("x"), member.userId],
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("can be withdrawn while open, and then no longer work", async () => {
    const { admin, member, stranger, teamId } = await fullTeam("Withdraw");
    const { id, codeHash } = await invite(db, admin, teamId);
    const withdraw = (person: TestIdentity) =>
      db.queryAs(
        person.userId,
        "delete from osirus.team_invitations where id = $1 returning id",
        [id],
      );

    expect(await withdraw(member)).toEqual([]);
    expect(await withdraw(admin)).toHaveLength(1);
    expect(await join(db, stranger, codeHash)).toBe("invalid");
  });

  it("keep a person in one team at a time", async () => {
    const one = await fullTeam("OneA");
    const other = await fullTeam("OneB");
    const { codeHash } = await invite(db, other.lead, other.teamId);

    expect(await join(db, one.member, codeHash)).toBe("in_other_team");
    // Nor can somebody in a team start one of their own.
    await expect(startTeam(db, one.member)).rejects.toThrow(
      /team_members_one_team/,
    );
    const teams = await db.raw(
      "select id from osirus.teams where owner_id = $1",
      [one.member.userId],
    );
    expect(teams).toEqual([]);
  });

  it("say before joining which team it is, and nothing to anyone without the code", async () => {
    const { lead, stranger, teamId } = await fullTeam("Preview");
    const { codeHash } = await invite(db, lead, teamId, { role: "admin" });
    const preview = (person: TestIdentity, hash: string) =>
      db
        .queryAs<{
          outcome: string;
          team_name: string | null;
          role: string | null;
          invited_by: string | null;
        }>(person.userId, "select * from osirus.team_invitation($1)", [hash])
        .then((rows) => rows[0]!);

    expect(await preview(stranger, codeHash)).toMatchObject({
      outcome: "open",
      team_name: "Muster GmbH",
      role: "admin",
      invited_by: "LeaPreview",
    });
    expect(await preview(stranger, sha256("geraten"))).toMatchObject({
      outcome: "invalid",
      team_name: null,
      invited_by: null,
    });
    // Reading does not use the invitation up.
    expect(await join(db, stranger, codeHash)).toBe("joined");
  });
});

describe("the plan of a team follows the subscription", () => {
  it("starts without seats, opens with the paid subscription and counts them", async () => {
    const lead = await seedPerson(db, "LeaPlan");
    const teamId = await startTeam(db, lead);
    expect(await teamRow(db, teamId)).toMatchObject({
      plan: null,
      seats: 0,
      state: "new",
      subscription_live: false,
    });

    const id = await storeSubscription(db, lead.userId, { seats: 3 });
    expect(await teamRow(db, teamId)).toMatchObject({
      plan: "team",
      seats: 3,
      state: "active",
      subscription_live: true,
    });

    // More seats and the larger plan.
    await storeSubscription(db, lead.userId, {
      id,
      plan: "business",
      seats: 8,
    });
    expect(await teamRow(db, teamId)).toMatchObject({
      plan: "business",
      seats: 8,
      state: "active",
    });
  });

  it("closes the team while a payment is open and opens it again afterwards", async () => {
    const lead = await seedPerson(db, "LeaPastDue");
    const member = await seedPerson(db, "MiaPastDue");
    const teamId = await startTeam(db, lead, { seats: 2 });
    await addMember(db, lead, teamId, member);
    const [{ id }] = (await db.raw<{ id: string }>(
      "select stripe_subscription_id as id from osirus.billing_subscriptions where user_id = $1",
      [lead.userId],
    )) as [{ id: string }];
    const seated = async () =>
      (
        await db.querySystem<{ ok: boolean }>(
          "select osirus.holds_team_seat($1, $2) as ok",
          [teamId, member.userId],
        )
      )[0]!.ok;

    await storeSubscription(db, lead.userId, { id, status: "past_due" });
    expect(await teamRow(db, teamId)).toMatchObject({
      state: "payment_due",
      subscription_live: true,
    });
    expect(await seated()).toBe(false);

    await storeSubscription(db, lead.userId, { id, status: "active" });
    expect(await teamRow(db, teamId)).toMatchObject({ state: "active" });
    expect(await seated()).toBe(true);

    await storeSubscription(db, lead.userId, { id, status: "canceled" });
    expect(await teamRow(db, teamId)).toMatchObject({
      state: "ended",
      subscription_live: false,
    });
    expect(await seated()).toBe(false);
  });

  it("does not open for fewer seats than the plans are sold with", async () => {
    const lead = await seedPerson(db, "LeaFew");
    const teamId = await startTeam(db, lead);

    const id = await storeSubscription(db, lead.userId, {
      seats: MIN_TEAM_SEATS - 1,
    });
    expect(await teamRow(db, teamId)).toMatchObject({
      seats: MIN_TEAM_SEATS - 1,
      state: "too_few_seats",
    });
    const seat = async () =>
      (
        await db.querySystem<{ ok: boolean }>(
          "select osirus.holds_team_seat($1, $2) as ok",
          [teamId, lead.userId],
        )
      )[0]!.ok;
    // Not even for the person who pays.
    expect(await seat()).toBe(false);

    // The database and the billing configuration agree on the minimum.
    await storeSubscription(db, lead.userId, { id, seats: MIN_TEAM_SEATS });
    expect(await teamRow(db, teamId)).toMatchObject({ state: "active" });
    expect(await seat()).toBe(true);
  });

  it("takes the seat of whoever joined last when seats are reduced, never the lead's", async () => {
    const { lead, admin, member, teamId } = await fullTeam("Fewer", 3);
    const [{ id }] = (await db.raw<{ id: string }>(
      "select stripe_subscription_id as id from osirus.billing_subscriptions where user_id = $1",
      [lead.userId],
    )) as [{ id: string }];

    await storeSubscription(db, lead.userId, { id, seats: 2 });

    const roster = await db.queryAs<{ user_id: string; seated: boolean }>(
      member.userId,
      "select user_id, seated from osirus.team_roster($1)",
      [teamId],
    );
    expect(
      Object.fromEntries(roster.map((r) => [r.user_id, r.seated])),
    ).toEqual({
      [lead.userId]: true,
      [admin.userId]: true,
      [member.userId]: false,
    });
  });

  it("ignores a personal plan, and lets a team go back to one", async () => {
    const lead = await seedPerson(db, "LeaPersonal");
    const teamId = await startTeam(db, lead);
    const id = await storeSubscription(db, lead.userId, {
      plan: "ultra_200",
      seats: 1,
    });
    expect(await teamRow(db, teamId)).toMatchObject({ state: "new", seats: 0 });

    // The same subscription becomes a team plan, and later a personal one.
    await storeSubscription(db, lead.userId, { id, plan: "team", seats: 4 });
    expect(await teamRow(db, teamId)).toMatchObject({
      state: "active",
      seats: 4,
    });
    await storeSubscription(db, lead.userId, { id, plan: "pro", seats: 1 });
    expect(await teamRow(db, teamId)).toMatchObject({
      state: "ended",
      subscription_live: false,
    });
  });

  it("carries a cancelled subscription to its end", async () => {
    const lead = await seedPerson(db, "LeaCancel");
    const teamId = await startTeam(db, lead);
    await storeSubscription(db, lead.userId, {
      seats: 2,
      cancelAtPeriodEnd: true,
    });

    expect(await teamRow(db, teamId)).toMatchObject({
      state: "active",
      cancel_at_period_end: true,
    });
  });

  it("finds a subscription that was paid before the team was started", async () => {
    const lead = await seedPerson(db, "LeaEarly");
    await storeSubscription(db, lead.userId, { plan: "business", seats: 6 });

    const teamId = await startTeam(db, lead);

    expect(await teamRow(db, teamId)).toMatchObject({
      plan: "business",
      seats: 6,
      state: "active",
    });
  });

  it("opens the operator's own team without a subscription, at the smallest size", async () => {
    const lead = await seedPerson(db, "LeaOperator");
    const teamId = await startTeam(db, lead);

    await db.querySystem("select osirus.open_team_for_operator($1)", [
      lead.userId,
    ]);

    expect(await teamRow(db, teamId)).toMatchObject({
      plan: "business",
      seats: MIN_TEAM_SEATS,
      state: "active",
      subscription_live: false,
    });
    // A subscription that is paid for counts before the free opening.
    await storeSubscription(db, lead.userId, { plan: "team", seats: 9 });
    expect(await teamRow(db, teamId)).toMatchObject({ plan: "team", seats: 9 });
  });
});

describe("the end of a team", () => {
  it("is not possible while its subscription can still bill", async () => {
    const { lead, admin, teamId } = await fullTeam("End");
    const [{ id }] = (await db.raw<{ id: string }>(
      "select stripe_subscription_id as id from osirus.billing_subscriptions where user_id = $1",
      [lead.userId],
    )) as [{ id: string }];
    const dissolve = (person: TestIdentity) =>
      db.queryAs(
        person.userId,
        "delete from osirus.teams where id = $1 returning id",
        [teamId],
      );

    expect(await dissolve(lead)).toEqual([]);
    await storeSubscription(db, lead.userId, { id, status: "canceled" });
    // Not by an admin either: it is the lead's to end.
    expect(await dissolve(admin)).toEqual([]);
    expect(await dissolve(lead)).toHaveLength(1);
    expect(await roles(teamId)).toEqual({});
  });

  it("takes the team along when its lead's account is deleted", async () => {
    const { lead, admin, member, teamId } = await fullTeam("Gone");

    // As lib/privacy/account.ts does it: the person's own workspace, then
    // the person.
    await db.querySystem(
      "delete from osirus.organizations where created_by = $1",
      [lead.userId],
    );
    await db.querySystem("delete from osirus.users where id = $1", [
      lead.userId,
    ]);

    expect(
      await db.raw("select id from osirus.teams where id = $1", [teamId]),
    ).toEqual([]);
    // The others keep their accounts and are free to join elsewhere.
    const others = await db.raw(
      "select id from osirus.users where id = any($1::uuid[])",
      [[admin.userId, member.userId]],
    );
    expect(others).toHaveLength(2);
  });
});

describe("the migration", () => {
  const source = readFileSync(
    joinPath(process.cwd(), "db", "migrations", "050_teams.sql"),
    "utf8",
  );

  it("can run a second time, statement by statement, without losing anything", async () => {
    const { teamId, member } = await fullTeam("Twice");
    const before = await teamRow(db, teamId);
    const kinds = () =>
      db
        .raw<{ def: string }>(
          "select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'notifications_kind_check'",
        )
        .then((rows) => rows[0]!.def);
    const kindsBefore = await kinds();

    for (const statement of splitSqlStatements(source) as string[])
      await db.raw(statement);

    expect(await teamRow(db, teamId)).toEqual(before);
    expect(Object.keys(await roles(teamId))).toContain(member.userId);
    expect(await kinds()).toBe(kindsBefore);
  });

  it("keeps every kind of inbox message that existed and adds the team's", async () => {
    const [row] = await db.raw<{ def: string }>(
      "select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'notifications_kind_check'",
    );
    for (const kind of [
      "approval_needed",
      "automation_completed",
      "automation_failed",
      "run_blocked",
      "connector_expired",
      "cancellation_received",
      "provider_credit_low",
      "bot_message",
      "routine_skipped",
      "team_member",
      "team_task",
    ])
      expect(row!.def).toContain(`'${kind}'`);
  });
});
