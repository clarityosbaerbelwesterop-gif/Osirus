import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { cellValue, parseCsv } from "../src/lib/teams/csv";
import { matchColumns } from "../src/lib/teams/customer-columns";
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
  endPlan,
  entriesOf,
  rowsOf,
} from "./helpers/team-customers";
import { fullTeam } from "./helpers/team-hub";

// Customers in from a file and out into one, through the routes and against
// the real schema: all or nothing, never twice, and only of one's own team.

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  person: null as TestIdentity | null,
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
  loadProductSession: async () =>
    holder.person
      ? {
          user: { id: holder.person.userId, email: "p@firma.example" },
          identity: holder.person,
        }
      : null,
}));

const importRoute = await import("../src/app/api/teams/customers/import/route");
const exportRoute = await import("../src/app/api/teams/customers/export/route");
const { listCustomers } = await import("../src/lib/teams/customers");

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(() => {
  holder.person = null;
});

/** The first guess for the columns, as the page makes it. */
function columnsOf(text: string) {
  const [header = [], ...rows] = parseCsv(text).rows;
  return matchColumns(header, rows);
}

async function send(
  who: TestIdentity | null,
  text: string,
  more: Record<string, unknown> = {},
) {
  holder.person = who;
  const response = await importRoute.POST(
    new Request("https://osirus.test/api/teams/customers/import", {
      method: "POST",
      headers: {
        origin: "https://osirus.test",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        key: randomUUID(),
        text,
        columns: columnsOf(text),
        state: "customer",
        ownerId: null,
        ...more,
      }),
    }),
  );
  return {
    status: response.status,
    ...((await response.json()) as Record<string, unknown>),
  };
}

async function download(who: TestIdentity | null, list: string) {
  holder.person = who;
  const response = await exportRoute.GET(
    new Request(`https://osirus.test/api/teams/customers/export?list=${list}`),
  );
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
    await response.arrayBuffer(),
  );
  return { status: response.status, headers: response.headers, text };
}
/** The cells of a downloaded file, as they were before it was made safe. */
const cellsOf = (text: string) =>
  parseCsv(text).rows.map((row) => row.map(cellValue));

const names = async (who: TestIdentity, teamId: string) =>
  (
    await listCustomers(who.userId, teamId, {
      search: "",
      state: null,
      mine: false,
      after: null,
    })
  ).customers.map((one) => one.name);

const FILE = [
  "Firma;Ansprechpartner;Funktion;E-Mail;Telefon;Ort;Website;Straße",
  "Kunz GmbH;Tom Kunz;Chef;tom@kunz.example;+49 40 12345;Hamburg;kunz.example;Weg 1",
  "Kunz GmbH;Ina Meier;;ina@kunz.example;;;;",
  ";Bärbel Østergård;;b@example.org;0451 99;Lübeck;;",
].join("\r\n");

describe("a file of customers", () => {
  it("becomes customers with their contacts, in the name of whoever sends it", async () => {
    const { admin, member, teamId } = await fullTeam(db, "In");

    expect(
      await send(admin, FILE, { state: "lead", ownerId: member.userId }),
    ).toEqual({ status: 201, now: true, customers: 2, contacts: 2 });

    const [kunz] = await db.raw<Record<string, unknown>>(
      `select id, kind, state, website, email, phone, city, note, owner_id,
              created_by
         from osirus.team_customers where team_id = $1 and name = 'Kunz GmbH'`,
      [teamId],
    );
    expect(kunz).toMatchObject({
      kind: "company",
      state: "lead",
      website: "https://kunz.example",
      city: "Hamburg",
      note: "Straße: Weg 1",
      owner_id: member.userId,
      created_by: admin.userId,
    });
    expect(
      (await entriesOf(db, kunz!.id as string)).map((one) => [
        one.kind,
        one.actor_id,
      ]),
    ).toEqual([
      ["created", admin.userId],
      ["contact_added", admin.userId],
      ["contact_added", admin.userId],
    ]);
    expect(await names(member, teamId)).toEqual([
      "Bärbel Østergård",
      "Kunz GmbH",
    ]);
  });

  it("changes nothing when it is sent twice, and doubles nobody when chosen again", async () => {
    const { lead, teamId } = await fullTeam(db, "Twice");
    const key = randomUUID();
    await send(lead, FILE, { key });
    const before = await rowsOf(db, teamId);

    expect(await send(lead, FILE, { key })).toEqual({
      status: 200,
      now: false,
      customers: 2,
      contacts: 2,
    });
    expect(await rowsOf(db, teamId)).toBe(before);

    // The same file another day, with one more person in it.
    expect(await send(lead, `${FILE}\r\nKunz GmbH;Neu Dabei;;;;;;`)).toEqual({
      status: 201,
      now: true,
      customers: 0,
      contacts: 1,
    });
  });

  it("is taken in as a whole or not at all", async () => {
    const { lead, teamId } = await fullTeam(db, "Whole");

    expect(await send(lead, `${FILE}\r\nLetzte;;;kaputt@;;;;`)).toEqual({
      status: 400,
      error: "invalid_file",
      message: "Zeile 5: „kaputt@“ ist keine E-Mail-Adresse.",
    });
    expect(await send(lead, FILE, { state: null })).toMatchObject({
      status: 400,
      message: "Wähl noch, welchen Stand die neuen Kunden bekommen.",
    });
    expect(await send(lead, FILE, { columns: ["email"] })).toMatchObject({
      status: 400,
      error: "invalid_file",
    });
    expect(await send(lead, "Firma")).toMatchObject({
      status: 400,
      error: "invalid_file",
    });
    expect(await send(lead, FILE, { columns: ["preis"] })).toMatchObject({
      status: 400,
      error: "invalid_request",
    });
    expect(await rowsOf(db, teamId)).toBe(0);
  });

  it("is refused when it is too large, before anything reads it", async () => {
    const { lead } = await fullTeam(db, "Large");
    expect(await send(lead, `Firma\n${"x".repeat(4_000_000)}`)).toMatchObject({
      status: 413,
      error: "payload_too_large",
    });
  });

  it("is for lead and admins of a team that is paid for", async () => {
    const { lead, admin, member, stranger, teamId } = await fullTeam(db, "Who");
    const other = await fullTeam(db, "WhoElse");

    expect(await send(null, FILE)).toMatchObject({ status: 401 });
    expect(await send(member, FILE)).toMatchObject({
      status: 403,
      error: "admins_only",
    });
    expect(await send(stranger, FILE)).toMatchObject({ status: 404 });
    expect(
      await send(admin, FILE, { ownerId: other.member.userId }),
    ).toMatchObject({ status: 409, error: "no_member" });

    await endPlan(db, lead);
    expect(await send(lead, FILE)).toMatchObject({
      status: 409,
      error: "team_idle",
    });
    expect(await rowsOf(db, teamId)).toBe(0);
    expect(await rowsOf(db, other.teamId)).toBe(0);
  });

  it("knows only the customers of its own team", async () => {
    const mine = await fullTeam(db, "OwnA");
    const theirs = await fullTeam(db, "OwnB");
    const kunz = await addCustomer(db, theirs.member, theirs.teamId, {
      name: "Kunz GmbH",
    });

    // Known there, but new here; and nothing of theirs is completed.
    expect(await send(mine.lead, FILE)).toMatchObject({ customers: 2 });
    expect(await entriesOf(db, kunz)).toHaveLength(1);
    expect(await names(theirs.member, theirs.teamId)).toEqual(["Kunz GmbH"]);
  });

  it("may have 2.000 lines", async () => {
    const { lead, teamId } = await fullTeam(db, "Many");
    const text = `Firma;Kontakt;E-Mail\n${Array.from(
      { length: 2_000 },
      (_, n) => `Firma ${n};Person ${n};p${n}@firma.example`,
    ).join("\n")}`;

    const start = performance.now();
    expect(await send(lead, text)).toMatchObject({
      status: 201,
      customers: 2_000,
      contacts: 2_000,
    });
    // Each line takes as long as the first, however many are there already.
    expect(performance.now() - start).toBeLessThan(20_000);

    // And comes out again, page after page.
    const { text: all } = await download(lead, "customers");
    expect(cellsOf(all)).toHaveLength(2_001);
    expect(new Set(cellsOf(all).map(([name]) => name)).size).toBe(2_001);
    expect(await rowsOf(db, teamId)).toBeGreaterThan(6_000);
  }, 60_000);
});

/** A team with one of everything, and texts a spreadsheet must not run. */
async function hansen(label: string) {
  const team = await fullTeam(db, label);
  const { lead, member, teamId } = team;
  const customerId = await addCustomer(db, member, teamId, {
    name: "Hansen & Partner; Büro",
    website: "https://hansen.example",
    email: "buero@hansen.example",
    phone: "+49 451 5550100",
    city: "Lübeck",
    note: '=HYPERLINK("https://example.org")\nZweite "Zeile"',
    state: "customer",
    owner_id: lead.userId,
  });
  const contactId = await addContact(db, member, teamId, customerId, {
    name: "Birte Hansen",
    job_title: "Inhaberin",
    email: "birte@hansen.example",
    phone: "0451 1",
    note: "- mag Tee",
  });
  await addContact(db, member, teamId, customerId, { name: "Ada Hansen" });
  await addCustomer(db, member, teamId, {
    kind: "person",
    name: "@Ina Meier",
    job_title: "Ärztin",
    email: "ina@example.org",
    phone: "0451 2",
  });
  await addCustomer(db, member, teamId, { name: "Leer GmbH" });
  await addDeal(db, member, teamId, customerId, {
    title: "+Empfang",
    amount_cents: 1_245_050,
    contact_id: contactId,
    owner_id: member.userId,
    expected_on: "2027-01-15",
  });
  await addEntry(db, member, teamId, customerId, {
    kind: "call",
    contact_id: contactId,
    happened_on: "2026-12-18",
    body: "=matt",
  });
  return { ...team, customerId };
}

describe("the customers as a file", () => {
  it("has a line for every contact, and nothing a spreadsheet would run", async () => {
    const { admin } = await hansen("Out");

    const { status, headers, text } = await download(admin, "customers");

    expect(status).toBe(200);
    expect(headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(headers.get("cache-control")).toBe("no-store");
    expect(headers.get("content-disposition")).toMatch(
      /^attachment; filename="kunden-20\d\d-\d\d-\d\d\.csv"/,
    );
    expect(text.startsWith("\uFEFFFirma;Website;")).toBe(true);
    for (const row of parseCsv(text).rows)
      for (const cell of row) expect(cell).not.toMatch(/^[=+\-@\t\r]/);
    const [header, ...rows] = cellsOf(text);
    expect(header).toHaveLength(14);
    const company = [
      "Hansen & Partner; Büro",
      "https://hansen.example",
      "buero@hansen.example",
      "+49 451 5550100",
      "Lübeck",
      "Kunde",
      '=HYPERLINK("https://example.org")\nZweite "Zeile"',
    ];
    const day = expect.stringMatching(/^\d\d\.\d\d\.20\d\d$/);
    expect(rows).toEqual([
      [
        ...["", "", "", "", "", "Interessent", "", "@Ina Meier", "Ärztin"],
        ...["ina@example.org", "0451 2", "", "", day],
      ],
      [...company, "Ada Hansen", "", "", "", "", "LeaOut", day],
      [
        ...company,
        ...["Birte Hansen", "Inhaberin", "birte@hansen.example", "0451 1"],
        ...["- mag Tee", "LeaOut", day],
      ],
      ["Leer GmbH", "", "", "", "", "Interessent", ...Array(7).fill(""), day],
    ]);
  });

  it("can be taken in again without a loss", async () => {
    const from = await hansen("From");
    const to = await fullTeam(db, "To");
    const { text } = await download(from.lead, "customers");

    expect(await send(to.lead, text, { state: null })).toEqual({
      status: 201,
      now: true,
      customers: 3,
      contacts: 2,
    });

    const plain = (rows: string[][]) => rows.map((row) => row.slice(0, 12));
    const again = await download(to.lead, "customers");
    expect(plain(cellsOf(again.text))).toEqual(plain(cellsOf(text)));
  });

  it("comes with the deals and with everything that happened", async () => {
    const { lead } = await hansen("Rest");

    const deals = await download(lead, "deals");
    expect(deals.headers.get("content-disposition")).toContain("vorgaenge-");
    const day = expect.stringMatching(/^\d\d\.\d\d\.20\d\d$/);
    expect(cellsOf(deals.text)).toEqual([
      [
        ...["Vorgang", "Kunde", "Kontakt", "Phase", "Seit", "Betrag in Euro"],
        ...["Abschluss erwartet", "Grund", "Zuständig", "Angelegt am"],
      ],
      [
        ...["+Empfang", "Hansen & Partner; Büro", "Birte Hansen", "Neu", day],
        ...["12450,50", "15.01.2027", "", "MiaRest", day],
      ],
    ]);

    const history = await download(lead, "history");
    const rows = cellsOf(history.text);
    expect(rows[0]).toEqual(["Kunde", "Datum", "Wer", "Was", "Text"]);
    expect(rows).toContainEqual([
      "Hansen & Partner; Büro",
      "18.12.2026",
      "MiaRest",
      "hat einen Anruf mit Birte Hansen festgehalten",
      "=matt",
    ]);
    expect(rows).toContainEqual([
      "Leer GmbH",
      day,
      "MiaRest",
      "hat die Firma angelegt",
      "",
    ]);
  });

  it("of a team without any still names its columns", async () => {
    const { lead } = await fullTeam(db, "None");
    for (const [list, first] of [
      ["customers", "Firma"],
      ["deals", "Vorgang"],
      ["history", "Kunde"],
    ] as const) {
      const [columns, ...rows] = cellsOf((await download(lead, list)).text);
      expect(columns![0]).toBe(first);
      expect(rows).toEqual([]);
    }
  });

  it("leaves nothing out of a long history", async () => {
    const { lead, member, teamId, customerId } = await hansen("Long");
    await db.raw(
      `insert into osirus.team_customer_events
         (team_id, customer_id, kind, actor_id, happened_on, body)
       select $1, $2, 'note', $3, date '2026-01-01' + (n % 40), 'Notiz ' || n
         from generate_series(1, 1100) n`,
      [teamId, customerId, member.userId],
    );
    const rows = cellsOf((await download(lead, "history")).text);
    const notes = rows
      .map((row) => row[4]!)
      .filter((one) => /^Notiz/.test(one));
    expect(new Set(notes).size).toBe(1_100);
    // The oldest first, as one reads a story.
    const days = rows
      .filter((row) => row[0]!.startsWith("Hansen"))
      .map((row) => row[1]!.split(".").reverse().join("-"));
    expect(days).toEqual([...days].sort());
  });

  it("is for lead and admins, of their own team only, and also while it rests", async () => {
    const mine = await hansen("MineOut");
    const theirs = await fullTeam(db, "TheirsOut");

    expect((await download(null, "customers")).status).toBe(401);
    expect((await download(mine.member, "customers")).status).toBe(403);
    expect((await download(mine.stranger, "customers")).status).toBe(404);
    expect((await download(mine.lead, "members")).status).toBe(400);
    expect((await download(mine.lead, "toString")).status).toBe(400);
    for (const list of ["customers", "deals", "history"])
      expect(cellsOf((await download(theirs.lead, list)).text)).toHaveLength(1);

    await endPlan(db, mine.lead);
    expect(cellsOf((await download(mine.lead, "customers")).text)).toHaveLength(
      5,
    );
  });
});
