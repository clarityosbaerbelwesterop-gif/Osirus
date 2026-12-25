import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
  endPlan,
} from "./helpers/team-customers";
import { fullTeam } from "./helpers/team-hub";

// The customer pages as they are served, against a real database: what a
// member finds there, and that another team's customer shows nothing of
// itself.

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  reader: null as TestIdentity | null,
}));

vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));
vi.mock("../src/lib/product/session", () => ({
  requireProductSession: async () => ({ identity: holder.reader }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({ push() {}, replace() {}, refresh() {} }),
}));
vi.mock("../src/components/shell/page-frame", () => ({
  PageFrame: (props: { title: string; children: ReactNode }) =>
    createElement(
      "main",
      null,
      createElement("h1", null, props.title),
      props.children,
    ),
}));

const { default: CustomersPage } =
  await import("../src/app/app/team/customers/page");
const { default: FilesPage } =
  await import("../src/app/app/team/customers/files/page");
const { default: DealsPage } =
  await import("../src/app/app/team/customers/deals/page");
const { default: CustomerPage, generateMetadata } =
  await import("../src/app/app/team/customers/[customerId]/page");
const { default: TaskPage } =
  await import("../src/app/app/team/tasks/[taskId]/page");

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});

const html = async (page: Promise<ReactElement>) =>
  renderToStaticMarkup(await page);
const read = async (page: Promise<ReactElement>) =>
  (await html(page))
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const list = (reader: TestIdentity, query: Record<string, string> = {}) => {
  holder.reader = reader;
  return read(CustomersPage({ searchParams: Promise.resolve(query) }));
};
const deals = (reader: TestIdentity, query: Record<string, string> = {}) => {
  holder.reader = reader;
  return read(DealsPage({ searchParams: Promise.resolve(query) }));
};
const at = (reader: TestIdentity, customerId: string) => {
  holder.reader = reader;
  return { params: Promise.resolve({ customerId }) };
};

describe("the list of customers", () => {
  it("shows the whole team's, one's own and those of a state", async () => {
    const { lead, member, teamId } = await fullTeam(db, "Liste");
    await addCustomer(db, lead, teamId, {
      name: "Anker Bau",
      owner_id: lead.userId,
      state: "customer",
      city: "Kiel",
    });
    const mine = await addCustomer(db, member, teamId, {
      name: "Berger Dach",
      owner_id: member.userId,
    });
    await addContact(db, member, teamId, mine, { name: "Bea Berger" });
    await addDeal(db, member, teamId, mine, { amount_cents: 1_250_050 });

    const all = await list(member);
    expect(all).toContain("Alle 2");
    expect(all).toContain("Meine 1");
    expect(all).toMatch(/Anker Bau Kunde Kiel .*Berger Dach Interessent/);
    expect(all).toContain("Bea Berger");
    expect(all).toMatch(/1 offener Vorgang, 12\.500,50\s€/);

    const own = await list(member, { wer: "meine" });
    expect(own).toContain("Berger Dach");
    expect(own).not.toContain("Anker Bau");

    const customers = await list(member, { stand: "kunde" });
    expect(customers).toContain("Anker Bau");
    expect(customers).not.toContain("Berger Dach");

    expect(await list(member, { stand: "ehemalig" })).toContain(
      "Niemand mit diesem Stand",
    );
  });

  it("explains itself while it is empty, and offers one thing to do", async () => {
    const { lead } = await fullTeam(db, "Leer");

    const page = await list(lead);

    expect(page).toContain("Noch keine Kunden");
    expect(page).toContain("Ersten Kunden anlegen");
    expect(page).not.toContain("Neuer Kunde");
  });

  it("sends somebody without a team to its beginning", async () => {
    const { stranger } = await fullTeam(db, "Ohne");
    await expect(list(stranger)).rejects.toThrow("redirect /app/team");
    await expect(deals(stranger)).rejects.toThrow("redirect /app/team");
    await expect(
      CustomerPage(at(stranger, crypto.randomUUID())),
    ).rejects.toThrow("redirect /app/team");
  });
});

describe("customers from a file and into one", () => {
  const files = (reader: TestIdentity) => {
    holder.reader = reader;
    return read(FilesPage());
  };

  it("is for lead and admins, and only they are led there", async () => {
    const { lead, member, stranger, teamId } = await fullTeam(db, "Datei");
    expect(await list(lead)).toContain("Aus einer Datei übernehmen");
    expect(await list(member)).not.toContain("Datei übernehmen");
    await addCustomer(db, member, teamId, { name: "Horn OHG" });
    expect(await list(lead)).toContain("Import und Export");
    expect(await list(member)).not.toContain("Import und Export");

    const page = await files(lead);
    expect(page).toContain("Datei auswählen");
    expect(page).toContain("Kunden und Kontakte");
    await expect(files(member)).rejects.toThrow("redirect /app/team/customers");
    await expect(files(stranger)).rejects.toThrow("redirect /app/team");
  });

  it("still lets a resting team take its customers along", async () => {
    const { lead, teamId } = await fullTeam(db, "Ruht");
    await addCustomer(db, lead, teamId, { name: "Horn OHG" });
    await endPlan(db, lead);

    expect(await list(lead)).toContain("Import und Export");
    const page = await files(lead);
    expect(page).toContain("Kunden und Kontakte");
    expect(page).not.toContain("Datei auswählen");
  });
});

describe("the deals of a team", () => {
  it("stand by phase, with how many there are and what they add up to", async () => {
    const { lead, member, teamId } = await fullTeam(db, "Vorgaenge");
    const customer = await addCustomer(db, lead, teamId, { name: "Falk AG" });
    const deal = (title: string, row: object) =>
      addDeal(db, lead, teamId, customer, { title, ...row });
    await deal("Dach", { amount_cents: 100_000, owner_id: lead.userId });
    await deal("Fenster", { amount_cents: 50_050 });
    await deal("Türen", { phase: "won", amount_cents: 700_000 });

    const all = await deals(lead);
    expect(all).toMatch(/Neu 2 1\.500,50\s€/);
    expect(all).toMatch(/Gewonnen 1 7\.000\s€/);
    expect(all).toMatch(/Angebot 0 0\s€ Keine/);
    expect(all).toMatch(/Offen: 2 Vorgänge, zusammen 1\.500,50\s€/);
    expect(all).toContain("Falk AG");

    const mine = await deals(lead, { wer: "meine" });
    expect(mine).toMatch(/Neu 1 1\.000\s€/);
    expect(mine).not.toContain("Fenster");

    // Somebody with none is told that the team has some.
    const none = await deals(member, { wer: "meine" });
    expect(none).toContain("Du hast keine Vorgänge");
    expect(none).toContain("Alle Vorgänge ansehen");
  });
});

describe("a customer's page", () => {
  it("has everything about them in one place", async () => {
    const { lead, member, teamId } = await fullTeam(db, "Seite");
    const customer = await addCustomer(db, lead, teamId, {
      name: "Gerber & Sohn",
      phone: "0221 1234",
      website: "https://gerber.example",
      note: "Zahlt pünktlich.",
      owner_id: member.userId,
    });
    const contact = await addContact(db, lead, teamId, customer, {
      name: "Gisela Gerber",
      job_title: "Einkauf",
    });
    const deal = await addDeal(db, lead, teamId, customer, {
      title: "Neue Theke",
      contact_id: contact,
    });
    await addEntry(db, member, teamId, customer, {
      kind: "call",
      contact_id: contact,
      body: "Ruft nächste Woche zurück.",
    });
    await addTask(db, lead, teamId, {
      title: "Theke ausmessen",
      customer_id: customer,
      deal_id: deal,
    });
    const done = await addTask(db, lead, teamId, {
      title: "Schon erledigt",
      customer_id: customer,
    });
    await db.queryAs(
      lead.userId,
      "update osirus.team_tasks set state = 'done' where id = $1",
      [done],
    );

    const page = await html(CustomerPage(at(lead, customer)));
    const text = await read(CustomerPage(at(lead, customer)));

    expect(page).toContain('href="tel:02211234"');
    expect(page).toContain('href="https://gerber.example"');
    expect(text).toContain("gerber.example");
    expect(text).toContain("Zahlt pünktlich.");
    expect(text).toContain("Gisela Gerber Einkauf");
    expect(text).toContain("Neue Theke");
    expect(text).toContain("Kontakt: Gisela Gerber");
    expect(text).toContain("Theke ausmessen");
    expect(text).not.toContain("Schon erledigt");
    expect(text).toContain("Ruft nächste Woche zurück.");
    // The latest first.
    expect(text.indexOf("hat einen Anruf mit Gisela Gerber")).toBeLessThan(
      text.indexOf("hat die Firma angelegt"),
    );
    expect(await generateMetadata(at(lead, customer))).toEqual({
      title: "Gerber & Sohn",
    });
  });

  it("gives nothing away to another team, or for a wrong address", async () => {
    const ours = await fullTeam(db, "Unser");
    const theirs = await fullTeam(db, "Euer");
    const customer = await addCustomer(db, ours.lead, ours.teamId, {
      name: "Vertraulich KG",
    });

    for (const address of [customer, "keine-kennung"]) {
      expect(await generateMetadata(at(theirs.lead, address))).toEqual({
        title: "Kunde",
      });
      const page = await read(CustomerPage(at(theirs.lead, address)));
      expect(page).toContain("Diesen Kunden gibt es nicht mehr");
      expect(page).not.toContain("Vertraulich");
    }
    expect(await list(theirs.lead)).not.toContain("Vertraulich");
  });

  it("is linked from a task about them, with their open deals", async () => {
    const { lead, teamId } = await fullTeam(db, "Aufgabe");
    const customer = await addCustomer(db, lead, teamId, { name: "Horn OHG" });
    await addDeal(db, lead, teamId, customer, { title: "Carport" });
    await addDeal(db, lead, teamId, customer, { title: "Zaun", phase: "won" });
    const task = await addTask(db, lead, teamId, {
      title: "Anrufen",
      customer_id: customer,
    });

    holder.reader = lead;
    const page = await html(
      TaskPage({ params: Promise.resolve({ taskId: task }) }),
    );

    expect(page).toContain(`href="/app/team/customers/${customer}"`);
    expect(page).toContain("Horn OHG");
    expect(page).toContain("Carport");
    // What is settled is no longer offered.
    expect(page).not.toContain("Zaun");
  });
});
