import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs script without type declarations
import { splitSqlStatements } from "../scripts/lib/sql-statements.mjs";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";
import {
  addContact,
  addCustomer,
  addDeal,
  addEntry,
  addTask,
  entriesOf,
  everythingOf,
  rowsOf,
} from "./helpers/team-customers";
import { fullTeam as paidTeam, storeSubscription } from "./helpers/team-hub";

// Customers as the database guards them (migration 052), below every route
// and screen: who reads and writes, that nothing points into another team,
// a history that writes itself, and deleting that really deletes.

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
}, 120_000);

afterAll(async () => {
  await db.close();
});

const fullTeam = (label: string, seats?: number) => paidTeam(db, label, seats);

/** The team stops being paid for; everything stays readable. */
const suspend = async (lead: TestIdentity) => {
  const [row] = await db.raw<{ id: string }>(
    "select stripe_subscription_id as id from osirus.billing_subscriptions where user_id = $1",
    [lead.userId],
  );
  await storeSubscription(db, lead.userId, { id: row!.id, status: "past_due" });
};

const remove = (by: TestIdentity, table: string, id: string) =>
  db
    .queryAs(
      by.userId,
      `delete from osirus.${table} where id = $1 returning id`,
      [id],
    )
    .then((rows) => rows.length);

/** As lib/privacy/account.ts does it: the own workspace, then the sign-in. */
const deleteAccount = async (person: TestIdentity) => {
  await db.queryAs(
    person.userId,
    "delete from osirus.organizations where created_by = $1",
    [person.userId],
  );
  await db.queryAs(person.userId, "select osirus.delete_own_auth_user()");
};

const kindsOf = async (customerId: string) =>
  (await entriesOf(db, customerId)).map((row) => row.kind);

const DENIED = { code: "42501" };
const NO_SUCH_ROW = { code: "23503" };
const NOT_ALLOWED_VALUE = { code: "23514" };

describe("who reads and writes a team's customers", () => {
  it("shows them to every member and to nobody outside, whichever way they ask", async () => {
    const { lead, member, stranger, teamId } = await fullTeam("Read");
    const other = await fullTeam("ReadOther");
    const customer = await addCustomer(db, lead, teamId);
    await addContact(db, lead, teamId, customer);
    await addDeal(db, lead, teamId, customer);
    await addEntry(db, lead, teamId, customer);

    const count = async (person: TestIdentity, table: string) =>
      (
        await db.queryAs(
          person.userId,
          `select team_id from osirus.${table} where team_id = $1`,
          [teamId],
        )
      ).length;
    for (const table of [
      "team_customers",
      "team_contacts",
      "team_deals",
      "team_customer_events",
    ]) {
      expect(await count(member, table), table).toBeGreaterThan(0);
      expect(await count(stranger, table), table).toBe(0);
      expect(await count(other.lead, table), table).toBe(0);
    }
    const history =
      "select * from osirus.team_customer_history($1, null, null, 50)";
    expect(
      (await db.queryAs(member.userId, history, [customer])).length,
    ).toBeGreaterThan(0);
    expect(await db.queryAs(stranger.userId, history, [customer])).toEqual([]);
    expect(await db.queryAs(other.lead.userId, history, [customer])).toEqual(
      [],
    );
  });

  it("lets a member write, only with a seat in an active team and in their own name", async () => {
    const { lead, admin, member, stranger, teamId } = await fullTeam(
      "Write",
      3,
    );
    const customer = await addCustomer(db, member, teamId);

    // In somebody else's name, or in a team one is not in.
    await expect(
      addCustomer(db, member, teamId, { created_by: lead.userId }),
    ).rejects.toMatchObject(DENIED);
    await expect(addCustomer(db, stranger, teamId)).rejects.toMatchObject(
      DENIED,
    );
    await expect(
      addEntry(db, member, teamId, customer, { actor_id: lead.userId }),
    ).rejects.toMatchObject(DENIED);

    await suspend(lead);
    for (const attempt of [
      () => addCustomer(db, admin, teamId),
      () => addContact(db, admin, teamId, customer),
      () => addDeal(db, admin, teamId, customer),
      () => addEntry(db, admin, teamId, customer),
    ])
      await expect(attempt()).rejects.toMatchObject(DENIED);
    expect(
      await db.queryAs(
        member.userId,
        "update osirus.team_customers set name = 'Neu' where id = $1 returning id",
        [customer],
      ),
    ).toEqual([]);
    // Reading goes on.
    expect(
      await db.queryAs(
        member.userId,
        "select name from osirus.team_customers where id = $1",
        [customer],
      ),
    ).toEqual([{ name: "Muster GmbH" }]);
  });

  it("changes nothing in another team, even with the right number", async () => {
    const a = await fullTeam("ChangeA");
    const b = await fullTeam("ChangeB");
    const customer = await addCustomer(db, a.lead, a.teamId);
    const contact = await addContact(db, a.lead, a.teamId, customer);
    const deal = await addDeal(db, a.lead, a.teamId, customer);
    const entry = await addEntry(db, a.lead, a.teamId, customer);

    for (const [table, set] of [
      ["team_customers", "name = 'Fremd'"],
      ["team_contacts", "name = 'Fremd'"],
      ["team_deals", "title = 'Fremd'"],
    ] as const)
      expect(
        await db.queryAs(
          b.lead.userId,
          `update osirus.${table} set ${set} where team_id = $1 returning id`,
          [a.teamId],
        ),
        table,
      ).toEqual([]);
    expect(await remove(b.lead, "team_customers", customer)).toBe(0);
    expect(await remove(b.lead, "team_contacts", contact)).toBe(0);
    expect(await remove(b.lead, "team_deals", deal)).toBe(0);
    expect(await remove(b.lead, "team_customer_events", entry)).toBe(0);
    expect(await everythingOf(db, a.teamId)).not.toContain("Fremd");
  });

  it("keeps what the application may not write out of its reach", async () => {
    const { lead, teamId } = await fullTeam("Columns");
    const customer = await addCustomer(db, lead, teamId);
    const deal = await addDeal(db, lead, teamId, customer);
    await addEntry(db, lead, teamId, customer);

    for (const [table, set] of [
      ["team_customers", "kind = 'person'"],
      ["team_customers", "team_id = gen_random_uuid()"],
      ["team_customers", "created_by = null"],
      ["team_contacts", "customer_id = gen_random_uuid()"],
      ["team_deals", "customer_id = gen_random_uuid()"],
      ["team_deals", "phase_since = now()"],
      ["team_customer_events", "body = 'anders'"],
      ["team_customer_events", "actor_id = null"],
    ] as const)
      await expect(
        db.queryAs(lead.userId, `update osirus.${table} set ${set}`),
        `${table}: ${set}`,
      ).rejects.toMatchObject(DENIED);
    // What the database writes down itself, nobody can make up.
    for (const row of [
      { kind: "deal_phase", body: null },
      { kind: "created", body: null },
    ])
      await expect(
        addEntry(db, lead, teamId, customer, row),
        row.kind,
      ).rejects.toMatchObject(DENIED);
    await expect(
      addEntry(db, lead, teamId, customer, { deal_id: deal }),
    ).rejects.toMatchObject(DENIED);
  });

  it("takes only a web address as website, and knows companies from people", async () => {
    const { lead, teamId } = await fullTeam("Values");
    for (const row of [
      { website: "javascript:alert(1)" },
      { website: "muster.de" },
      { website: "https://muster.de/ zwei" },
      { email: "kein Punkt" },
      { state: "vip" },
      { name: "   " },
      { job_title: "Inhaberin" },
      { kind: "person", website: "https://weber.example" },
    ])
      await expect(
        addCustomer(db, lead, teamId, row),
        JSON.stringify(row),
      ).rejects.toMatchObject(NOT_ALLOWED_VALUE);
    const customer = await addCustomer(db, lead, teamId);
    for (const row of [
      { amount_cents: -1 },
      { amount_cents: 100_000_000_001 },
      { phase: "lost" },
      { phase: "won", lost_reason: "Zu teuer" },
      { phase: "vielleicht" },
    ])
      await expect(
        addDeal(db, lead, teamId, customer, row),
        JSON.stringify(row),
      ).rejects.toMatchObject(NOT_ALLOWED_VALUE);
  });
});

describe("a reference never leaves the team, nor the customer", () => {
  it("refuses a colleague, a customer, a contact or a deal of another team", async () => {
    const a = await fullTeam("RefA");
    const b = await fullTeam("RefB");
    const mine = await addCustomer(db, a.lead, a.teamId);
    const theirs = await addCustomer(db, b.lead, b.teamId);
    const theirContact = await addContact(db, b.lead, b.teamId, theirs);
    const theirDeal = await addDeal(db, b.lead, b.teamId, theirs);

    for (const [what, attempt] of Object.entries({
      "customer's owner": () =>
        addCustomer(db, a.lead, a.teamId, { owner_id: b.member.userId }),
      "deal's owner": () =>
        addDeal(db, a.lead, a.teamId, mine, { owner_id: b.member.userId }),
      "contact's company": () => addContact(db, a.lead, a.teamId, theirs),
      "deal's customer": () => addDeal(db, a.lead, a.teamId, theirs),
      "deal's contact": () =>
        addDeal(db, a.lead, a.teamId, mine, { contact_id: theirContact }),
      "entry's customer": () => addEntry(db, a.lead, a.teamId, theirs),
      "entry's contact": () =>
        addEntry(db, a.lead, a.teamId, mine, { contact_id: theirContact }),
      "task's customer": () =>
        addTask(db, a.lead, a.teamId, { customer_id: theirs }),
      "task's deal": () =>
        addTask(db, a.lead, a.teamId, {
          customer_id: mine,
          deal_id: theirDeal,
        }),
    }))
      await expect(attempt(), what).rejects.toMatchObject(NO_SUCH_ROW);
    expect(await everythingOf(db, a.teamId)).not.toContain(theirs);
    expect((await entriesOf(db, theirs)).map((row) => row.actor_id)).toEqual(
      expect.not.arrayContaining([a.lead.userId]),
    );
  });

  it("refuses a contact or a deal of another customer of the same team", async () => {
    const { lead, teamId } = await fullTeam("RefSame");
    const one = await addCustomer(db, lead, teamId, { name: "Eins GmbH" });
    const two = await addCustomer(db, lead, teamId, { name: "Zwei GmbH" });
    const contact = await addContact(db, lead, teamId, two);
    const deal = await addDeal(db, lead, teamId, two);

    await expect(
      addDeal(db, lead, teamId, one, { contact_id: contact }),
    ).rejects.toMatchObject(NO_SUCH_ROW);
    await expect(
      addEntry(db, lead, teamId, one, { contact_id: contact }),
    ).rejects.toMatchObject(NO_SUCH_ROW);
    await expect(
      addTask(db, lead, teamId, { customer_id: one, deal_id: deal }),
    ).rejects.toMatchObject(NO_SUCH_ROW);
  });

  it("keeps no deal on a task without its customer", async () => {
    const { lead, teamId } = await fullTeam("TaskDeal");
    const customer = await addCustomer(db, lead, teamId);
    const deal = await addDeal(db, lead, teamId, customer);

    const loose = await addTask(db, lead, teamId, { deal_id: deal });
    const task = await addTask(db, lead, teamId, {
      customer_id: customer,
      deal_id: deal,
    });
    await db.queryAs(
      lead.userId,
      "update osirus.team_tasks set customer_id = null where id = $1",
      [task],
    );

    expect(
      await db.raw(
        "select customer_id, deal_id from osirus.team_tasks where id = any($1::uuid[])",
        [[loose, task]],
      ),
    ).toEqual([
      { customer_id: null, deal_id: null },
      { customer_id: null, deal_id: null },
    ]);
  });
});

describe("the history that writes itself", () => {
  it("records who created, edited, gave and moved a customer, without the old values", async () => {
    const { lead, admin, member, teamId } = await fullTeam("Trace");
    const customer = await addCustomer(db, lead, teamId, {
      owner_id: member.userId,
      phone: "0221 111",
    });
    const change = (by: TestIdentity, set: string) =>
      db.queryAs(
        by.userId,
        `update osirus.team_customers set ${set} where id = $1`,
        [customer],
      );
    await change(admin, "phone = '0221 222', city = 'Köln'");
    await change(admin, `owner_id = '${admin.userId}'`);
    await change(member, "state = 'customer'");
    // Saved without a change: nothing happened.
    await change(member, "state = 'customer', phone = '0221 222'");

    expect(await entriesOf(db, customer)).toEqual([
      expect.objectContaining({
        kind: "created",
        actor_id: lead.userId,
        to_user: member.userId,
      }),
      expect.objectContaining({
        kind: "edited",
        actor_id: admin.userId,
        fields: ["phone", "city"],
      }),
      expect.objectContaining({
        kind: "owner",
        actor_id: admin.userId,
        from_user: member.userId,
        to_user: admin.userId,
      }),
      expect.objectContaining({
        kind: "state",
        actor_id: member.userId,
        from_value: "lead",
        to_value: "customer",
      }),
    ]);
    expect(JSON.stringify(await entriesOf(db, customer))).not.toContain(
      "0221 111",
    );
  });

  it("follows a deal through its phases and keeps why it was lost", async () => {
    const { lead, member, teamId } = await fullTeam("Deal");
    const customer = await addCustomer(db, lead, teamId);
    const deal = await addDeal(db, lead, teamId, customer, {
      amount_cents: 1_250_050,
      owner_id: lead.userId,
    });
    const change = (set: string) =>
      db.queryAs(
        member.userId,
        `update osirus.team_deals set ${set} where id = $1`,
        [deal],
      );
    const since = async () =>
      (
        await db.raw<{ at: string }>(
          "select phase_since::text as at from osirus.team_deals where id = $1",
          [deal],
        )
      )[0]!.at;

    const created = await since();
    await change("amount_cents = 1300000");
    expect(await since()).toBe(created);
    await change("phase = 'offer'");
    expect((await since()) > created).toBe(true);
    await change("phase = 'lost', lost_reason = 'Zu teuer'");
    await change("phase = 'talking', lost_reason = null");
    await change(`owner_id = '${member.userId}'`);

    const entries = (await entriesOf(db, customer)).filter(
      (row) => row.deal_id === deal,
    );
    expect(
      entries.map(({ kind, from_value, to_value, fields, body }) => [
        kind,
        from_value,
        to_value,
        fields,
        body,
      ]),
    ).toEqual([
      ["deal_created", null, "new", null, null],
      ["deal_edited", null, null, ["amount"], null],
      ["deal_phase", "new", "offer", null, null],
      ["deal_phase", "offer", "lost", null, "Zu teuer"],
      ["deal_phase", "lost", "talking", null, null],
      ["deal_owner", null, null, null, null],
    ]);
    expect(entries.at(-1)).toMatchObject({
      actor_id: member.userId,
      from_user: lead.userId,
      to_user: member.userId,
    });
  });

  it("is read latest first by day, page by page, with everyone's names", async () => {
    const { lead, member, teamId } = await fullTeam("Pages");
    const customer = await addCustomer(db, lead, teamId);
    const contact = await addContact(db, lead, teamId, customer);
    // Written down today, about a day before.
    await addEntry(db, member, teamId, customer, {
      kind: "call",
      happened_on: "2026-01-05",
      contact_id: contact,
      body: "Ruft im Februar wieder an.",
    });
    await addEntry(db, member, teamId, customer, {
      happened_on: "2026-01-05",
      body: "Später am selben Tag.",
    });
    type Read = {
      id: string;
      kind: string;
      entry_position: string;
      happened_on: string;
      actor_name: string;
      contact_name: string | null;
    };
    const page = (day: string | null, position: string | null) =>
      db.queryAs<Read>(
        lead.userId,
        `select id, kind, entry_position::text, happened_on::text, actor_name,
                contact_name
           from osirus.team_customer_history($1, $2::date, $3::bigint, 2)`,
        [customer, day, position],
      );

    const first = await page(null, null);
    const second = await page(
      first.at(-1)!.happened_on,
      first.at(-1)!.entry_position,
    );
    expect([...first, ...second].map((row) => row.kind)).toEqual([
      "contact_added",
      "created",
      "note",
      "call",
    ]);
    expect(second.at(-1)).toMatchObject({
      actor_name: "MiaPages",
      contact_name: "Anna Weber",
      happened_on: "2026-01-05",
    });
    expect(
      await page(second.at(-1)!.happened_on, second.at(-1)!.entry_position),
    ).toEqual([]);
  });

  it("says on the task that it moved to another customer", async () => {
    const { lead, member, teamId } = await fullTeam("TaskMove");
    const customer = await addCustomer(db, lead, teamId);
    const task = await addTask(db, lead, teamId);
    await db.queryAs(
      member.userId,
      "update osirus.team_tasks set customer_id = $2, title = 'Neu' where id = $1",
      [task, customer],
    );
    expect(
      await db.raw(
        "select kind, actor_id, fields from osirus.team_task_events where task_id = $1 order by position offset 1",
        [task],
      ),
    ).toEqual(
      expect.arrayContaining([
        { kind: "edited", actor_id: member.userId, fields: ["customer"] },
        { kind: "edited", actor_id: member.userId, fields: ["title"] },
      ]),
    );
  });
});

describe("deleting", () => {
  it("leaves nothing of a contact but that one was deleted", async () => {
    const { lead, admin, member, teamId } = await fullTeam("Forget");
    const customer = await addCustomer(db, lead, teamId);
    const contact = await addContact(db, lead, teamId, customer, {
      name: "Xaver Zöllner",
      email: "xaver@zoellner.example",
      phone: "0151 9988",
      note: "Hat Rückenprobleme.",
    });
    const deal = await addDeal(db, lead, teamId, customer, {
      contact_id: contact,
    });
    await addEntry(db, member, teamId, customer, {
      kind: "call",
      contact_id: contact,
      body: "Xaver Zöllner ist bis Montag krank.",
    });
    const kept = await addEntry(db, member, teamId, customer, {
      body: "Angebot bis Freitag.",
    });
    expect(await everythingOf(db, teamId)).toMatch(/Xaver|Zöllner|zoellner/i);

    expect(await remove(admin, "team_contacts", contact)).toBe(1);

    const left = await everythingOf(db, teamId);
    expect(left).not.toMatch(/Xaver|Zöllner|zoellner|0151 9988|Rücken|krank/i);
    expect(left).not.toContain(contact);
    const entries = await entriesOf(db, customer);
    expect(entries.map((row) => row.kind)).toEqual([
      "created",
      "deal_created",
      "note",
      "contact_deleted",
    ]);
    expect(entries.at(-1)).toMatchObject({
      actor_id: admin.userId,
      contact_id: null,
      body: null,
      fields: null,
    });
    expect(entries.some((row) => row.id === kept)).toBe(true);
    // The deal goes on without them, and that is no change to the deal.
    expect(
      await db.raw("select contact_id from osirus.team_deals where id = $1", [
        deal,
      ]),
    ).toEqual([{ contact_id: null }]);
  });

  it("takes everything along with a customer, but leaves the team its tasks", async () => {
    const { lead, admin, member, teamId } = await fullTeam("Whole");
    const customer = await addCustomer(db, lead, teamId, {
      kind: "person",
      name: "Xaver Zöllner",
      email: "xaver@zoellner.example",
    });
    const company = await addCustomer(db, lead, teamId, { name: "Bleibt AG" });
    const contact = await addContact(db, lead, teamId, company);
    const deal = await addDeal(db, lead, teamId, customer);
    await addEntry(db, member, teamId, customer, { body: "Zöllner ruft an." });
    const task = await addTask(db, member, teamId, {
      customer_id: customer,
      deal_id: deal,
      assignee_id: member.userId,
    });

    expect(await remove(admin, "team_customers", customer)).toBe(1);

    const left = await everythingOf(db, teamId);
    expect(left).not.toMatch(/Xaver|Zöllner|zoellner/i);
    expect(left).not.toContain(customer);
    expect(left).not.toContain(deal);
    expect(left).toContain(contact);
    expect(
      await db.raw(
        "select customer_id, deal_id, assignee_id from osirus.team_tasks where id = $1",
        [task],
      ),
    ).toEqual([
      { customer_id: null, deal_id: null, assignee_id: member.userId },
    ]);
    // Said once, although the deal and the customer went one after the other.
    expect(
      await db.raw(
        "select actor_id from osirus.team_task_events where task_id = $1 and kind = 'edited'",
        [task],
      ),
    ).toEqual([{ actor_id: admin.userId }]);
  });

  it("takes a deal's phases along and says that there was one", async () => {
    const { lead, teamId } = await fullTeam("DealGone");
    const customer = await addCustomer(db, lead, teamId);
    const deal = await addDeal(db, lead, teamId, customer);
    const task = await addTask(db, lead, teamId, {
      customer_id: customer,
      deal_id: deal,
    });
    await db.queryAs(
      lead.userId,
      "update osirus.team_deals set phase = 'lost', lost_reason = 'Zu teuer' where id = $1",
      [deal],
    );

    expect(await remove(lead, "team_deals", deal)).toBe(1);

    expect(await kindsOf(customer)).toEqual(["created", "deal_deleted"]);
    expect(await everythingOf(db, teamId)).not.toMatch(
      /Zu teuer|Dachsanierung/,
    );
    expect(
      await db.raw(
        "select customer_id, deal_id from osirus.team_tasks where id = $1",
        [task],
      ),
    ).toEqual([{ customer_id: customer, deal_id: null }]);
  });

  it("is for admins, and for whoever created it while nobody else worked on it", async () => {
    const { lead, admin, member, teamId } = await fullTeam("MayDelete");

    // The lead's: not for a member, even one who wrote on it.
    const theirs = await addCustomer(db, lead, teamId);
    await addEntry(db, member, teamId, theirs);
    expect(await remove(member, "team_customers", theirs)).toBe(0);
    expect(await remove(admin, "team_customers", theirs)).toBe(1);

    // One's own: with a contact, a deal and notes of one's own.
    const mine = await addCustomer(db, member, teamId);
    await addContact(db, member, teamId, mine);
    await addDeal(db, member, teamId, mine);
    await addEntry(db, member, teamId, mine);
    expect(await remove(member, "team_customers", mine)).toBe(1);

    // One's own, but a colleague has added to it since.
    const shared = await addCustomer(db, member, teamId);
    const contact = await addContact(db, member, teamId, shared);
    const deal = await addDeal(db, member, teamId, shared);
    await addEntry(db, lead, teamId, shared, { contact_id: contact });
    await db.queryAs(
      lead.userId,
      "update osirus.team_deals set phase = 'offer' where id = $1",
      [deal],
    );
    expect(await remove(member, "team_customers", shared)).toBe(0);
    expect(await remove(member, "team_contacts", contact)).toBe(0);
    expect(await remove(member, "team_deals", deal)).toBe(0);
    for (const [table, id] of [
      ["team_contacts", contact],
      ["team_deals", deal],
      ["team_customers", shared],
    ] as const)
      expect(await remove(admin, table, id), table).toBe(1);
  });

  it("of an entry is for its author and for admins, never of what the database wrote", async () => {
    const { lead, admin, member, teamId } = await fullTeam("Entry");
    const customer = await addCustomer(db, lead, teamId);
    const [created] = await entriesOf(db, customer);
    const byLead = await addEntry(db, lead, teamId, customer);
    const byMember = await addEntry(db, member, teamId, customer);

    expect(await remove(member, "team_customer_events", byLead)).toBe(0);
    expect(await remove(member, "team_customer_events", byMember)).toBe(1);
    expect(await remove(admin, "team_customer_events", byLead)).toBe(1);
    expect(await remove(lead, "team_customer_events", created!.id)).toBe(0);
    expect(await kindsOf(customer)).toEqual(["created"]);
  });

  it("does not wait until the team is paid for again", async () => {
    const { lead, admin, teamId } = await fullTeam("Unpaid");
    const customer = await addCustomer(db, lead, teamId);
    const contact = await addContact(db, lead, teamId, customer);
    await suspend(lead);

    expect(await remove(admin, "team_contacts", contact)).toBe(1);
    expect(await remove(admin, "team_customers", customer)).toBe(1);
  });
});

describe("when a person or a team goes", () => {
  it("shows a former member nothing and keeps what they wrote", async () => {
    const { lead, admin, member, teamId } = await fullTeam("Leaves");
    const customer = await addCustomer(db, member, teamId, {
      owner_id: member.userId,
    });
    const deal = await addDeal(db, member, teamId, customer, {
      owner_id: member.userId,
    });
    await addEntry(db, member, teamId, customer);

    expect(
      await db.queryAs(
        admin.userId,
        "delete from osirus.team_members where user_id = $1 returning user_id",
        [member.userId],
      ),
    ).toHaveLength(1);

    for (const table of [
      "team_customers",
      "team_contacts",
      "team_deals",
      "team_customer_events",
    ])
      expect(
        await db.queryAs(member.userId, `select team_id from osirus.${table}`),
        table,
      ).toEqual([]);
    expect(await remove(member, "team_customers", customer)).toBe(0);
    await expect(addEntry(db, member, teamId, customer)).rejects.toMatchObject(
      DENIED,
    );

    // Nobody looks after them now, and the history says since when.
    expect(
      await db.raw(
        `select k.owner_id, d.owner_id as deal_owner
           from osirus.team_customers k
           join osirus.team_deals d on d.id = $2 where k.id = $1`,
        [customer, deal],
      ),
    ).toEqual([{ owner_id: null, deal_owner: null }]);
    const history = await db.queryAs<{
      kind: string;
      actor_name: string | null;
      from_name: string | null;
      to_id: string | null;
    }>(
      lead.userId,
      "select kind, actor_name, from_name, to_id from osirus.team_customer_history($1, null, null, 50)",
      [customer],
    );
    expect(history).toContainEqual({
      kind: "note",
      actor_name: "MiaLeaves",
      from_name: null,
      to_id: null,
    });
    for (const kind of ["owner", "deal_owner"])
      expect(history).toContainEqual({
        kind,
        actor_name: "AdamLeaves",
        from_name: "MiaLeaves",
        to_id: null,
      });
  });

  it("takes a deleted account's name out and leaves its work to the team", async () => {
    const { lead, member, teamId } = await fullTeam("Account");
    const customer = await addCustomer(db, member, teamId, {
      owner_id: member.userId,
    });
    await addContact(db, member, teamId, customer);
    await addDeal(db, member, teamId, customer, { owner_id: member.userId });
    await addEntry(db, member, teamId, customer);

    await deleteAccount(member);

    expect(await everythingOf(db, teamId)).not.toContain(member.userId);
    const history = await db.queryAs<{
      kind: string;
      actor_name: string | null;
    }>(
      lead.userId,
      "select kind, actor_name from osirus.team_customer_history($1, null, null, 50)",
      [customer],
    );
    expect(history.map((row) => row.kind).sort()).toEqual([
      "contact_added",
      "created",
      "deal_created",
      "deal_owner",
      "note",
      "owner",
    ]);
    expect(history.every((row) => row.actor_name === null)).toBe(true);
  });

  /** A team with one of everything, all of it hanging together. */
  const loadedTeam = async (label: string) => {
    const team = await fullTeam(label);
    const { lead, admin, member, teamId } = team;
    for (const [owner, colleague] of [
      [member, lead],
      [lead, admin],
    ] as const) {
      const customer = await addCustomer(db, lead, teamId, {
        owner_id: owner.userId,
      });
      const contact = await addContact(db, admin, teamId, customer);
      const deal = await addDeal(db, member, teamId, customer, {
        contact_id: contact,
        owner_id: colleague.userId,
      });
      await addEntry(db, member, teamId, customer, { contact_id: contact });
      await addTask(db, lead, teamId, {
        customer_id: customer,
        deal_id: deal,
        assignee_id: owner.userId,
      });
    }
    await db.queryAs(
      lead.userId,
      "select * from osirus.import_customers($1, null, $2::jsonb)",
      [randomUUID(), JSON.stringify([{ kind: "company", name: "Neu AG" }])],
    );
    expect(await rowsOf(db, teamId)).toBeGreaterThan(20);
    return team;
  };

  it("leaves no row of a dissolved team, however much hangs together", async () => {
    const other = await fullTeam("DissolveOther");
    const theirs = await addCustomer(db, other.lead, other.teamId);
    const { lead, teamId } = await loadedTeam("Dissolve");
    const [subscription] = await db.raw<{ id: string }>(
      "select stripe_subscription_id as id from osirus.billing_subscriptions where user_id = $1",
      [lead.userId],
    );
    await storeSubscription(db, lead.userId, {
      id: subscription!.id,
      status: "canceled",
    });

    expect(
      await db.queryAs(
        lead.userId,
        "delete from osirus.teams where id = $1 returning id",
        [teamId],
      ),
    ).toHaveLength(1);

    expect(await rowsOf(db, teamId)).toBe(0);
    expect(await kindsOf(theirs)).toEqual(["created"]);
  });

  it("lets a lead delete their account who created a task for themselves", async () => {
    const { lead, teamId } = await fullTeam("OwnTask");
    await addTask(db, lead, teamId, { assignee_id: lead.userId });

    await deleteAccount(lead);

    expect(await rowsOf(db, teamId)).toBe(0);
    expect(
      await db.raw("select id from osirus.users where id = $1", [lead.userId]),
    ).toEqual([]);
  });

  it("leaves none either when the lead's account is deleted", async () => {
    const { lead, member, teamId } = await loadedTeam("LeadGone");

    await deleteAccount(lead);

    expect(await rowsOf(db, teamId)).toBe(0);
    expect(
      await db.raw("select id from osirus.users where id = $1", [
        member.userId,
      ]),
    ).toHaveLength(1);
  });
});

describe("import_customers", () => {
  const importAs = (
    by: TestIdentity,
    customers: unknown[],
    input: { key?: string; owner?: string | null } = {},
  ) =>
    db
      .queryAs<{
        outcome: string;
        customers: number;
        contacts: number;
        completed: number;
      }>(
        by.userId,
        "select * from osirus.import_customers($1::uuid, $2::uuid, $3::jsonb)",
        [
          input.key ?? randomUUID(),
          input.owner ?? null,
          JSON.stringify(customers),
        ],
      )
      .then((rows) => rows[0]!);
  const names = (teamId: string) =>
    db
      .raw<{ name: string }>(
        "select name from osirus.team_customers where team_id = $1 order by name_key",
        [teamId],
      )
      .then((rows) => rows.map((row) => row.name));

  it("takes in companies with their people and private customers", async () => {
    const { admin, member, teamId } = await fullTeam("Import");
    const result = await importAs(
      admin,
      [
        {
          kind: "company",
          name: "Ärztehaus Süd",
          website: "https://aerztehaus.example",
          city: "Köln",
          state: "customer",
          contacts: [
            { name: "Anna Weber", email: "anna@aerztehaus.example" },
            { name: "Ben Krause", job_title: "Einkauf" },
          ],
        },
        { kind: "person", name: "Xaver Zöllner", phone: "0151 1" },
      ],
      { owner: member.userId },
    );

    expect(result).toEqual({
      outcome: "imported",
      customers: 2,
      contacts: 2,
      completed: 0,
    });
    expect(
      await db.queryAs(
        member.userId,
        `select kind, name, city, state, owner_id, created_by,
                (select count(*)::int from osirus.team_contacts c
                  where c.customer_id = k.id) as contacts
           from osirus.team_customers k order by name_key`,
      ),
    ).toEqual([
      {
        kind: "company",
        name: "Ärztehaus Süd",
        city: "Köln",
        state: "customer",
        owner_id: member.userId,
        created_by: admin.userId,
        contacts: 2,
      },
      {
        kind: "person",
        name: "Xaver Zöllner",
        city: null,
        state: "lead",
        owner_id: member.userId,
        created_by: admin.userId,
        contacts: 0,
      },
    ]);
  });

  it("sent twice, creates nothing twice and answers the same", async () => {
    const { lead, teamId } = await fullTeam("Again");
    const key = randomUUID();
    const file = [{ kind: "company", name: "Eins" }];

    const [first, second] = [
      await importAs(lead, file, { key }),
      await importAs(lead, file, { key }),
    ];

    expect(first).toMatchObject({ outcome: "imported", customers: 1 });
    expect(second).toMatchObject({ outcome: "already", customers: 1 });
    expect(await names(teamId)).toEqual(["Eins"]);
    // Another team may happen to use the same number.
    const other = await fullTeam("AgainOther");
    expect(await importAs(other.lead, file, { key })).toMatchObject({
      outcome: "imported",
    });
  });

  it("adds what is missing to a customer who is there already, and overwrites nothing", async () => {
    const { lead, teamId } = await fullTeam("Complete");
    const known = await addCustomer(db, lead, teamId, {
      name: "Müller & Söhne GmbH",
      phone: "0221 100",
      state: "customer",
    });
    await addContact(db, lead, teamId, known, { name: "Anna Weber" });
    const file = [
      {
        kind: "company",
        name: "MÜLLER &  SÖHNE GMBH",
        phone: "0800 999",
        city: "Bonn",
        state: "former",
        contacts: [
          { name: "anna weber", email: "anna@mueller.example" },
          { name: "Ben Krause" },
        ],
      },
    ];

    expect(await importAs(lead, file)).toEqual({
      outcome: "imported",
      customers: 0,
      contacts: 1,
      completed: 1,
    });
    // The same file once more, chosen again: nothing is left to add.
    expect(await importAs(lead, file)).toEqual({
      outcome: "imported",
      customers: 0,
      contacts: 0,
      completed: 0,
    });
    expect(
      await db.raw(
        "select name, phone, city, state from osirus.team_customers where team_id = $1",
        [teamId],
      ),
    ).toEqual([
      {
        name: "Müller & Söhne GmbH",
        phone: "0221 100",
        city: "Bonn",
        state: "customer",
      },
    ]);
    expect(
      await db.raw(
        "select name, email from osirus.team_contacts where team_id = $1 order by name_key",
        [teamId],
      ),
    ).toEqual([
      { name: "Anna Weber", email: "anna@mueller.example" },
      { name: "Ben Krause", email: null },
    ]);
  });

  it("does not mix up two of the same name that differ", async () => {
    const { lead, teamId } = await fullTeam("Namesake");
    await importAs(lead, [
      { kind: "company", name: "Bäckerei Schmidt", city: "Köln" },
      { kind: "company", name: "Bäckerei Schmidt", city: "Bonn" },
      {
        kind: "company",
        name: "Bäckerei Schmidt",
        city: "Bonn",
        website: "https://schmidt-bonn.example",
      },
      { kind: "person", name: "Anna Weber", email: "anna@eins.example" },
      { kind: "person", name: "Anna Weber", email: "anna@zwei.example" },
      { kind: "company", name: "Anna Weber" },
    ]);
    expect(await names(teamId)).toEqual([
      "Anna Weber",
      "Anna Weber",
      "Anna Weber",
      "Bäckerei Schmidt",
      "Bäckerei Schmidt",
    ]);
  });

  it("is all or nothing: one bad line, and no line is there", async () => {
    const { lead, teamId } = await fullTeam("Atomic");
    const key = randomUUID();
    const good = { kind: "company", name: "Gut GmbH" };

    await expect(
      importAs(lead, [good, { kind: "company", name: "", contacts: [] }], {
        key,
      }),
    ).rejects.toMatchObject(NOT_ALLOWED_VALUE);
    await expect(
      importAs(lead, [{ ...good, contacts: [{ name: "A", email: "kein" }] }], {
        key,
      }),
    ).rejects.toMatchObject(NOT_ALLOWED_VALUE);

    expect(await rowsOf(db, teamId)).toBe(0);
    // The file can be corrected and sent again.
    expect(await importAs(lead, [good], { key })).toMatchObject({
      outcome: "imported",
      customers: 1,
    });
  });

  it("is refused to members, strangers and an unpaid team, and for an owner from elsewhere", async () => {
    const { lead, member, stranger, teamId } = await fullTeam("NoImport");
    const other = await fullTeam("NoImportOther");
    const file = [{ kind: "company", name: "Eins" }];

    await expect(importAs(member, file)).rejects.toMatchObject(DENIED);
    await expect(importAs(stranger, file)).rejects.toMatchObject(DENIED);
    await expect(
      importAs(lead, file, { owner: other.member.userId }),
    ).rejects.toMatchObject(NO_SUCH_ROW);
    await suspend(lead);
    await expect(importAs(lead, file)).rejects.toMatchObject(DENIED);
    expect(await rowsOf(db, teamId)).toBe(0);
  });
});

describe("a list of thousands", () => {
  it("is read in its order from the index, not sorted each time", async () => {
    const { lead, teamId } = await fullTeam("Many");
    await db.raw(
      `insert into osirus.team_customers (team_id, kind, name, created_by)
       select $1, 'company', 'Firma ' || md5(i::text), $2
         from generate_series(1, 5000) i`,
      [teamId, lead.userId],
    );
    await db.raw("analyze osirus.team_customers");

    const plan = await db.queryAs<{ "QUERY PLAN": string }>(
      lead.userId,
      `explain select id from osirus.team_customers
        where team_id = $1 and (name_key, id) > ('firma 5', $2::uuid)
        order by name_key, id limit 51`,
      [teamId, randomUUID()],
    );
    const text = plan.map((row) => row["QUERY PLAN"]).join("\n");
    expect(text).toContain("team_customers_name_idx");
    expect(text).not.toMatch(/Sort|Seq Scan/);
    // The policy is asked once, not for every row.
    expect(text).toMatch(/InitPlan/);
  });
});

describe("the migration", () => {
  it("can run a second time, statement by statement, without losing anything", async () => {
    const { lead, teamId } = await fullTeam("Twice");
    const customer = await addCustomer(db, lead, teamId);
    const deal = await addDeal(db, lead, teamId, customer);
    await addTask(db, lead, teamId, { customer_id: customer, deal_id: deal });
    const before = await everythingOf(db, teamId);

    const source = readFileSync(
      joinPath(process.cwd(), "db", "migrations", "052_team_customers.sql"),
      "utf8",
    );
    for (const statement of splitSqlStatements(source) as string[])
      await db.raw(statement);

    expect(await everythingOf(db, teamId)).toBe(before);
    // And the rules still hold: also with the references made anew, which
    // Postgres follows in another order from now on.
    await addEntry(db, lead, teamId, customer);
    const { member: outsider } = await fullTeam("TwiceOther");
    expect(
      await db.queryAs(outsider.userId, "select id from osirus.team_customers"),
    ).toEqual([]);
    await deleteAccount(lead);
    expect(await rowsOf(db, teamId)).toBe(0);
  });

  it("forces row-level security on every table it creates", async () => {
    const rows = await db.raw<{ relname: string }>(
      `select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'osirus' and c.relkind = 'r'
          and relname in ('team_customers', 'team_contacts', 'team_deals',
                          'team_customer_events', 'team_customer_imports')
          and c.relrowsecurity and c.relforcerowsecurity`,
    );
    expect(rows).toHaveLength(5);
  });
});
