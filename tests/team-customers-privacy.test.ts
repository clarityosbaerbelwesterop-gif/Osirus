import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase, type TestDatabase } from "./helpers/pglite";
import {
  addContact,
  addCustomer,
  addDeal,
  addEntry,
  addTask,
  everythingOf,
} from "./helpers/team-customers";
import { fullTeam } from "./helpers/team-hub";

// What the customers of a team mean for people's data: the copy a member can
// download is about them and nobody else, and a contact who is deleted is
// gone from everything the team can read or take along.

const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));

vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));

const { exportAccountData } = await import("../src/lib/privacy/account");
const { deleteCustomerData } = await import("../src/lib/teams/customer-delete");
const { exportCsv, EXPORTS } = await import("../src/lib/teams/customer-export");

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});

describe("the copy of a member's data", () => {
  it("says what they did for customers and when, and nothing about the customers", async () => {
    const { lead, member, teamId } = await fullTeam(db, "Copy");
    const customer = await addCustomer(db, member, teamId, {
      name: "Hansen Bau",
      email: "post@hansen.example",
      note: "Zahlt pünktlich",
      owner_id: member.userId,
    });
    const contact = await addContact(db, member, teamId, customer, {
      name: "Birte Hansen",
    });
    const deal = await addDeal(db, member, teamId, customer, {
      title: "Dachstuhl",
      owner_id: member.userId,
    });
    await addEntry(db, member, teamId, customer, {
      kind: "call",
      contact_id: contact,
      body: "Will ein Angebot",
      happened_on: "2026-11-02",
    });
    await addEntry(db, lead, teamId, customer, { body: "Von der Leitung" });

    const copy = await exportAccountData(member as never);

    expect(copy).not.toHaveProperty("notAvailable");
    expect(copy.data.teamCustomerEntries).toEqual(
      ["created", "contact_added", "deal_created", "call"].map((kind) => ({
        customer_id: customer,
        kind,
        happened_on:
          kind === "call"
            ? "2026-11-02"
            : expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
        created_at: expect.any(String),
      })),
    );
    expect(copy.data.teamCustomersAssigned).toEqual([{ id: customer }]);
    expect(copy.data.teamDealsAssigned).toEqual([
      { id: deal, customer_id: customer },
    ]);
    expect(JSON.stringify(copy.data)).not.toMatch(
      /Hansen|hansen|Dachstuhl|pünktlich|Angebot|Leitung/,
    );
    expect(copy.note).toContain("Die Angaben zu den Kunden selbst");
  });

  it("has nothing of a team they are no longer in", async () => {
    const { lead, member, teamId } = await fullTeam(db, "Left");
    const customer = await addCustomer(db, member, teamId, {
      owner_id: member.userId,
    });
    await addEntry(db, member, teamId, customer);
    await db.queryAs(
      lead.userId,
      "delete from osirus.team_members where user_id = $1",
      [member.userId],
    );

    const { data } = await exportAccountData(member as never);

    expect(data.teamCustomerEntries).toEqual([]);
    expect(data.teamCustomersAssigned).toEqual([]);
  });
});

describe("a contact who asks to be forgotten", () => {
  it("is in nothing any more that the team reads or takes along", async () => {
    const { lead, member, teamId } = await fullTeam(db, "Forget");
    const customer = await addCustomer(db, lead, teamId, { name: "Kern AG" });
    const contact = await addContact(db, member, teamId, customer, {
      name: "Wilhelmine Vergessmich",
      email: "wilhelmine@kern.example",
      phone: "0451 777",
      note: "Hat im Mai Geburtstag",
    });
    await addDeal(db, member, teamId, customer, {
      title: "Neue Theke",
      contact_id: contact,
    });
    for (const kind of ["note", "call", "meeting", "email"])
      await addEntry(db, member, teamId, customer, {
        kind,
        contact_id: contact,
        body: `Vergessmich, ${kind}`,
      });
    await addEntry(db, member, teamId, customer, { body: "Über die Firma" });
    await addTask(db, lead, teamId, { customer_id: customer });

    expect(
      await deleteCustomerData(lead.userId, teamId, "contact", contact),
    ).toBe("deleted");

    const trace = /vergessmich|wilhelmine|0451 777|Geburtstag/i;
    expect(await everythingOf(db, teamId)).not.toMatch(trace);
    let files = "";
    for (const list of Object.keys(EXPORTS) as (keyof typeof EXPORTS)[])
      for await (const piece of exportCsv(lead.userId, teamId, list))
        files += piece;
    expect(files).not.toMatch(trace);
    // What was not about them is still there, and that there was somebody.
    expect(files).toContain("Neue Theke");
    expect(files).toContain("Über die Firma");
    expect(files).toContain("Kontakt gelöscht");
  });
});
