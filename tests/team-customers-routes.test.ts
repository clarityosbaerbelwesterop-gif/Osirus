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
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";
import { entriesOf, everythingOf } from "./helpers/team-customers";
import { fullTeam, storeSubscription } from "./helpers/team-hub";

// The routes for customers as the screens call them: what they answer, what
// they keep to themselves, and that a request can never name a team. The
// database is real; only the session is a stub.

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

const customers = await import("../src/app/api/teams/customers/route");
const customer =
  await import("../src/app/api/teams/customers/[customerId]/route");
const search = await import("../src/app/api/teams/customers/search/route");
const similar = await import("../src/app/api/teams/customers/similar/route");
const contacts =
  await import("../src/app/api/teams/customers/[customerId]/contacts/route");
const contact = await import("../src/app/api/teams/contacts/[contactId]/route");
const customerDeals =
  await import("../src/app/api/teams/customers/[customerId]/deals/route");
const deals = await import("../src/app/api/teams/deals/route");
const deal = await import("../src/app/api/teams/deals/[dealId]/route");
const entries =
  await import("../src/app/api/teams/customers/[customerId]/entries/route");
const entry = await import("../src/app/api/teams/entries/[entryId]/route");
const tasks = await import("../src/app/api/teams/tasks/route");
const task = await import("../src/app/api/teams/tasks/[taskId]/route");
const store = await import("../src/lib/teams/customers");
const { customerDeals: dealsOf, dealTotals } =
  await import("../src/lib/teams/deals");
const { listContacts } = await import("../src/lib/teams/contacts");
const { listTasks, loadTask } = await import("../src/lib/teams/tasks");
const { eventText } = await import("../src/lib/teams/task-types");
const { dayAfter, today } = await import("../src/lib/teams/words");

type Row = Record<string, unknown>;
type Answer = Row & { status: number; error?: string; message?: string };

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

const as = (who: TestIdentity) => {
  holder.person = who;
};

const request = (
  method: string,
  body?: unknown,
  { origin = "https://osirus.test", query = "" } = {},
) =>
  new Request(`https://osirus.test/api/teams${query}`, {
    method,
    headers: {
      origin,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const read = async (response: Response): Promise<Answer> => ({
  ...((await response.json()) as Row),
  status: response.status,
});
const at = <K extends string>(name: K, id: string) => ({
  params: Promise.resolve({ [name]: id } as Record<K, string>),
});

const api = {
  create: async (body: Row) =>
    read(await customers.POST(request("POST", body))),
  change: async (id: string, body: Row) =>
    read(await customer.PATCH(request("PATCH", body), at("customerId", id))),
  remove: async (id: string) =>
    read(await customer.DELETE(request("DELETE"), at("customerId", id))),
  search: async (body: Row) =>
    read(await search.POST(request("POST", body))) as Promise<
      Answer & {
        customers: { id: string; name: string; contact: string | null }[];
        next: { key: string; id: string } | null;
      }
    >,
  similar: async (body: Row) =>
    read(await similar.POST(request("POST", body))) as Promise<
      Answer & { similar: { id: string; name: string; why: string }[] }
    >,
  addContact: async (id: string, body: Row) =>
    read(await contacts.POST(request("POST", body), at("customerId", id))),
  changeContact: async (id: string, body: Row) =>
    read(await contact.PATCH(request("PATCH", body), at("contactId", id))),
  removeContact: async (id: string) =>
    read(await contact.DELETE(request("DELETE"), at("contactId", id))),
  addDeal: async (id: string, body: Row) =>
    read(await customerDeals.POST(request("POST", body), at("customerId", id))),
  deals: async (query: string) =>
    read(await deals.GET(request("GET", undefined, { query }))) as Promise<
      Answer & { deals: { id: string; title: string }[] }
    >,
  changeDeal: async (id: string, body: Row) =>
    read(await deal.PATCH(request("PATCH", body), at("dealId", id))),
  removeDeal: async (id: string) =>
    read(await deal.DELETE(request("DELETE"), at("dealId", id))),
  write: async (id: string, body: Row) =>
    read(await entries.POST(request("POST", body), at("customerId", id))),
  older: async (id: string, query: string) =>
    read(
      await entries.GET(
        request("GET", undefined, { query }),
        at("customerId", id),
      ),
    ) as Promise<
      Answer & {
        entries: { id: string; kind: string; body: string | null }[];
        more: boolean;
      }
    >,
  removeEntry: async (id: string) =>
    read(await entry.DELETE(request("DELETE"), at("entryId", id))),
  addTask: async (body: Row) => read(await tasks.POST(request("POST", body))),
  changeTask: async (id: string, body: Row) =>
    read(await task.PATCH(request("PATCH", body), at("taskId", id))),
};

const idIn = (answer: Answer, name: string) => {
  expect(answer.status, JSON.stringify(answer)).toBe(201);
  return (answer[name] as { id: string }).id;
};
const COMPANY = { kind: "company", name: "Muster GmbH" };
const NOTE = {
  kind: "note",
  body: "Will ein Angebot.",
  happenedOn: "2026-01-05",
};

const suspend = async (lead: TestIdentity) => {
  const [row] = await db.raw<{ id: string }>(
    "select stripe_subscription_id as id from osirus.billing_subscriptions where user_id = $1",
    [lead.userId],
  );
  await storeSubscription(db, lead.userId, { id: row!.id, status: "past_due" });
};

describe("who gets in", () => {
  it("nobody without a sign-in, from another site, or without a team", async () => {
    expect(await api.create(COMPANY)).toMatchObject({
      status: 401,
      error: "unauthorized",
    });
    const { member, stranger } = await fullTeam(db, "Doors");
    as(member);
    expect(
      await read(
        await customers.POST(
          request("POST", COMPANY, { origin: "https://evil.example" }),
        ),
      ),
    ).toMatchObject({ status: 403, error: "invalid_origin" });
    as(stranger);
    const id = randomUUID();
    for (const [name, attempt] of Object.entries({
      create: () => api.create(COMPANY),
      change: () => api.change(id, { name: "X" }),
      remove: () => api.remove(id),
      search: () => api.search({}),
      similar: () => api.similar({ name: "Muster" }),
      addContact: () => api.addContact(id, { name: "A" }),
      changeContact: () => api.changeContact(id, { name: "A" }),
      removeContact: () => api.removeContact(id),
      addDeal: () => api.addDeal(id, { title: "A" }),
      deals: () => api.deals("?phase=new&limit=10"),
      changeDeal: () => api.changeDeal(id, { title: "A" }),
      removeDeal: () => api.removeDeal(id),
      write: () => api.write(id, NOTE),
      older: () => api.older(id, "?day=2026-01-01&position=1"),
      removeEntry: () => api.removeEntry(id),
    }))
      expect(await attempt(), name).toMatchObject({
        status: 404,
        error: "no_team",
      });
  });

  it("only looks on while the team is not paid for, and can still delete", async () => {
    const { lead, member } = await fullTeam(db, "Idle");
    as(member);
    const id = idIn(await api.create(COMPANY), "customer");
    await suspend(lead);

    for (const [name, attempt] of Object.entries({
      create: () => api.create(COMPANY),
      change: () => api.change(id, { name: "X" }),
      addContact: () => api.addContact(id, { name: "A" }),
      addDeal: () => api.addDeal(id, { title: "A" }),
      write: () => api.write(id, NOTE),
      addTask: () => api.addTask({ title: "A", about: { customerId: id } }),
    }))
      expect(await attempt(), name).toMatchObject({
        status: 409,
        error: "team_idle",
      });
    expect((await api.search({})).customers).toHaveLength(1);
    expect(await api.remove(id)).toMatchObject({ status: 200, deleted: true });
  });

  it("answers for another team's things as if they were not there", async () => {
    const a = await fullTeam(db, "OursA");
    const b = await fullTeam(db, "OursB");
    as(a.lead);
    const id = idIn(await api.create(COMPANY), "customer");
    const person = idIn(await api.addContact(id, { name: "Anna" }), "contact");
    const offer = idIn(await api.addDeal(id, { title: "Dach" }), "deal");
    const note = idIn(await api.write(id, NOTE), "entry");
    const job = idIn(await api.addTask({ title: "Anrufen" }), "task");
    const before = await everythingOf(db, a.teamId);

    as(b.lead);
    const mine = idIn(await api.create(COMPANY), "customer");
    const myTask = idIn(await api.addTask({ title: "Meine" }), "task");
    for (const [name, attempt] of Object.entries({
      change: () => api.change(id, { name: "X" }),
      remove: () => api.remove(id),
      addContact: () => api.addContact(id, { name: "A" }),
      changeContact: () => api.changeContact(person, { name: "A" }),
      removeContact: () => api.removeContact(person),
      addDeal: () => api.addDeal(id, { title: "A" }),
      "deal with their contact": () =>
        api.addDeal(mine, { title: "A", contactId: person }),
      changeDeal: () => api.changeDeal(offer, { title: "A" }),
      removeDeal: () => api.removeDeal(offer),
      write: () => api.write(id, NOTE),
      "entry with their contact": () =>
        api.write(mine, { ...NOTE, contactId: person }),
      removeEntry: () => api.removeEntry(note),
      "task about them": () =>
        api.addTask({ title: "A", about: { customerId: id } }),
      "task about their deal": () =>
        api.changeTask(myTask, { about: { customerId: mine, dealId: offer } }),
      "their task": () => api.changeTask(job, { about: { customerId: mine } }),
    }))
      expect(await attempt(), name).toMatchObject({
        status: 404,
        error: "not_found",
      });
    for (const owner of [
      await api.create({ ...COMPANY, ownerId: a.member.userId }),
      await api.addDeal(mine, { title: "A", ownerId: a.member.userId }),
    ])
      expect(owner).toMatchObject({ status: 409, error: "no_member" });
    expect((await api.older(id, "?day=2099-01-01&position=1")).entries).toEqual(
      [],
    );
    expect((await api.search({ search: "Muster" })).customers).toEqual([
      expect.objectContaining({ id: mine }),
    ]);
    expect((await api.similar({ name: "Muster GmbH" })).similar).toEqual([
      expect.objectContaining({ id: mine }),
    ]);
    expect((await api.deals("?phase=new&limit=10")).deals).toEqual([]);
    expect(await everythingOf(db, a.teamId)).toBe(before);
  });

  it("never takes a team from the request", async () => {
    const a = await fullTeam(db, "SaysA");
    const b = await fullTeam(db, "SaysB");
    as(a.lead);
    const id = idIn(
      await api.create({
        ...COMPANY,
        teamId: b.teamId,
        team_id: b.teamId,
        createdBy: b.lead.userId,
      }),
      "customer",
    );
    expect(
      await db.raw(
        "select team_id, created_by from osirus.team_customers where id = $1",
        [id],
      ),
    ).toEqual([{ team_id: a.teamId, created_by: a.lead.userId }]);
  });
});

describe("customers and contacts", () => {
  it("are stored in one form, and changed only where asked", async () => {
    const { lead, member, teamId } = await fullTeam(db, "Form");
    as(lead);
    const id = idIn(
      await api.create({
        ...COMPANY,
        name: "  Muster   GmbH ",
        website: "www.Muster.de",
        email: "Info@Muster.de",
        phone: " 0221 123 ",
        note: "Zeile eins\r\nZeile zwei",
        ownerId: member.userId,
      }),
      "customer",
    );
    expect(await store.loadCustomer(lead.userId, teamId, id)).toMatchObject({
      name: "Muster GmbH",
      website: "https://www.muster.de",
      email: "info@muster.de",
      phone: "0221 123",
      city: null,
      note: "Zeile eins\nZeile zwei",
      state: "lead",
      ownerId: member.userId,
      deletable: true,
    });

    as(member);
    expect(
      await api.change(id, { phone: "", state: "customer", ownerId: null }),
    ).toMatchObject({ status: 200 });
    expect(await store.loadCustomer(member.userId, teamId, id)).toMatchObject({
      name: "Muster GmbH",
      phone: null,
      state: "customer",
      ownerId: null,
      deletable: false,
    });
    for (const wrong of [
      {},
      { name: "" },
      { website: "keine adresse" },
      { kind: "person" },
      { jobTitle: "Inhaberin" },
    ])
      expect(await api.change(id, wrong), JSON.stringify(wrong)).toMatchObject({
        status: 400,
        error: "invalid_request",
      });
  });

  it("are people at a company, or a private customer alone", async () => {
    const { lead, teamId } = await fullTeam(db, "People");
    as(lead);
    const company = idIn(await api.create(COMPANY), "customer");
    const person = idIn(
      await api.create({
        kind: "person",
        name: "Xaver Zöllner",
        jobTitle: "Rentner",
      }),
      "customer",
    );
    expect(await api.addContact(person, { name: "Anna" })).toMatchObject({
      status: 404,
    });
    expect(await api.change(person, { website: "x.de" })).toMatchObject({
      status: 400,
    });
    const anna = idIn(
      await api.addContact(company, {
        name: "Anna Weber",
        jobTitle: "Einkauf",
        email: "ANNA@muster.de",
      }),
      "contact",
    );
    expect(
      await api.changeContact(anna, { phone: "0151 1", jobTitle: "" }),
    ).toMatchObject({ status: 200 });
    idIn(
      await api.write(company, { ...NOTE, kind: "call", contactId: anna }),
      "entry",
    );
    expect(await listContacts(lead.userId, teamId, company)).toEqual([
      {
        id: anna,
        name: "Anna Weber",
        jobTitle: null,
        email: "anna@muster.de",
        phone: "0151 1",
        note: "",
        entries: 1,
        deletable: true,
      },
    ]);
    expect(await api.removeContact(anna)).toMatchObject({ deleted: true });
    expect(await api.removeContact(anna)).toMatchObject({ status: 404 });
    expect(await listContacts(lead.userId, teamId, company)).toEqual([]);
  });

  it("can be deleted by whoever has worked on them alone, else by an admin", async () => {
    const { admin, member, teamId } = await fullTeam(db, "Shared");
    as(member);
    const id = idIn(await api.create(COMPANY), "customer");
    const person = idIn(await api.addContact(id, { name: "Anna" }), "contact");
    const offer = idIn(await api.addDeal(id, { title: "Dach" }), "deal");
    as(admin);
    idIn(await api.write(id, { ...NOTE, contactId: person }), "entry");
    await api.changeDeal(offer, { phase: "offer" });

    as(member);
    for (const attempt of [
      () => api.remove(id),
      () => api.removeContact(person),
      () => api.removeDeal(offer),
    ])
      expect(await attempt()).toMatchObject({
        status: 403,
        error: "not_yours",
      });
    as(admin);
    expect(await api.removeDeal(offer)).toMatchObject({ deleted: true });
    expect(await api.removeContact(person)).toMatchObject({ deleted: true });
    expect(await api.remove(id)).toMatchObject({ deleted: true });
    expect((await api.search({})).customers).toEqual([]);
    expect(await store.loadCustomer(admin.userId, teamId, id)).toBeNull();
  });
});

describe("finding customers", () => {
  it("looks in names, contacts and e-mail addresses, however they are typed", async () => {
    const { lead } = await fullTeam(db, "Find");
    as(lead);
    const mueller = idIn(
      await api.create({ ...COMPANY, name: "Müller & Söhne GmbH" }),
      "customer",
    );
    await api.addContact(mueller, { name: "Anna Weber" });
    await api.addContact(mueller, {
      name: "René Straße",
      email: "rene@soehne.example",
    });
    idIn(
      await api.create({
        kind: "person",
        name: "Xaver Zöllner",
        email: "xaver@zoellner.example",
      }),
      "customer",
    );
    idIn(await api.create({ ...COMPANY, name: "100 % Bio_Laden" }), "customer");

    const found = async (words: string) =>
      (await api.search({ search: words })).customers.map((one) => [
        one.name,
        one.contact,
      ]);
    const MUELLER = "Müller & Söhne GmbH";
    expect(await found("müller")).toEqual([[MUELLER, "Anna Weber"]]);
    expect(await found("MUELLER &  s")).toEqual([[MUELLER, "Anna Weber"]]);
    expect(await found("strasse")).toEqual([[MUELLER, "René Straße"]]);
    expect(await found("Rene@Soehne")).toEqual([[MUELLER, "René Straße"]]);
    expect(await found("zoellner.example")).toEqual([["Xaver Zöllner", null]]);
    // What a pattern would read as "anything" is only itself here.
    expect(await found("%")).toEqual([["100 % Bio_Laden", null]]);
    expect(await found("o_l")).toEqual([["100 % Bio_Laden", null]]);
    expect(await found("\\")).toEqual([]);
    expect(await found("gibt es nicht")).toEqual([]);
    expect(await found("  ")).toHaveLength(3);
  });

  it("narrows by state and to one's own, and counts them", async () => {
    const { lead, member, teamId } = await fullTeam(db, "Filter");
    as(lead);
    for (const [name, state, ownerId] of [
      ["A", "lead", member.userId],
      ["B", "customer", member.userId],
      ["C", "customer", lead.userId],
      ["D", "former", null],
    ])
      idIn(await api.create({ ...COMPANY, name, state, ownerId }), "customer");
    const names = async (body: Row) =>
      (await api.search(body)).customers.map((one) => one.name).join("");

    as(member);
    expect(await names({})).toBe("ABCD");
    expect(await names({ state: "customer" })).toBe("BC");
    expect(await names({ mine: true })).toBe("AB");
    expect(await names({ mine: true, state: "customer", search: "b" })).toBe(
      "B",
    );
    expect(await store.countCustomers(member.userId, teamId, false)).toEqual({
      lead: 1,
      customer: 2,
      former: 1,
    });
    expect(await store.countCustomers(member.userId, teamId, true)).toEqual({
      lead: 1,
      customer: 1,
      former: 0,
    });
  });

  it("goes page by page through many of the same name, without a gap or a repeat", async () => {
    const { lead, teamId } = await fullTeam(db, "Pages");
    await db.raw(
      `insert into osirus.team_customers (team_id, kind, name, created_by)
       select $1, 'company', case when i % 3 = 0 then 'Ähnlich' else 'Firma ' || i end, $2
         from generate_series(1, 130) i`,
      [teamId, lead.userId],
    );
    as(lead);
    const seen: { id: string; name: string }[] = [];
    let after: unknown = null;
    let pages = 0;
    do {
      const page = await api.search({ after });
      seen.push(...page.customers);
      after = page.next;
      pages += 1;
      expect(pages).toBeLessThan(5);
    } while (after);

    expect(pages).toBe(3);
    expect(seen).toHaveLength(130);
    expect(new Set(seen.map((one) => one.id)).size).toBe(130);
    expect(seen[0]!.name).toBe("Ähnlich");
    expect(seen.at(-1)!.name).toBe("Firma 98");
  });

  it("points out who may be there already, and creates them all the same", async () => {
    const { lead } = await fullTeam(db, "Twin");
    as(lead);
    idIn(
      await api.create({
        ...COMPANY,
        name: "Müller & Sohn GmbH",
        website: "https://www.mueller-sohn.example/kontakt",
        city: "Köln",
      }),
      "customer",
    );
    const baker = idIn(
      await api.create({
        ...COMPANY,
        name: "Bäckerei",
        email: "info@baecker.example",
      }),
      "customer",
    );
    await api.addContact(baker, {
      name: "Anna Weber",
      email: "anna@baecker.example",
    });
    const hints = async (body: Row) =>
      (await api.similar(body)).similar.map(({ name, why }) => [name, why]);

    expect(await hints({ name: "mueller und sohn" })).toEqual([
      ["Müller & Sohn GmbH", "name"],
    ]);
    expect(
      await hints({ name: "Ganz anders", website: "mueller-sohn.example" }),
    ).toEqual([["Müller & Sohn GmbH", "website"]]);
    expect(await hints({ name: "X", email: "Info@baecker.example" })).toEqual([
      ["Bäckerei", "email"],
    ]);
    expect(await hints({ name: "X", email: "anna@baecker.example" })).toEqual([
      ["Bäckerei", "email"],
    ]);
    expect(await hints({ name: "anna  weber" })).toEqual([
      ["Bäckerei", "contact"],
    ]);
    expect(await hints({ name: "", website: "", email: "" })).toEqual([]);
    expect(await hints({ name: "Schreinerei" })).toEqual([]);
    expect(
      await api.create({ ...COMPANY, name: "Müller & Sohn" }),
    ).toMatchObject({ status: 201 });
  });
});

describe("deals", () => {
  it("move through their phases with a reason where one is needed", async () => {
    const { lead, member, teamId } = await fullTeam(db, "Deals");
    as(member);
    const id = idIn(await api.create(COMPANY), "customer");
    const offer = idIn(
      await api.addDeal(id, {
        title: "Dachsanierung",
        amountCents: 1_250_050,
        ownerId: lead.userId,
        expectedOn: "2027-02-01",
      }),
      "deal",
    );
    expect(await api.changeDeal(offer, { phase: "lost" })).toMatchObject({
      status: 400,
    });
    expect(
      await api.changeDeal(offer, { phase: "lost", lostReason: "Zu teuer" }),
    ).toMatchObject({ status: 200 });
    const [lost] = await dealsOf(member.userId, teamId, id);
    expect(lost).toMatchObject({
      title: "Dachsanierung",
      customerName: "Muster GmbH",
      amountCents: 1_250_050,
      phase: "lost",
      lostReason: "Zu teuer",
      expectedOn: "2027-02-01",
    });
    // Taken up again: the reason belongs to the past, and stays there.
    expect(await api.changeDeal(offer, { phase: "talking" })).toMatchObject({
      status: 200,
    });
    expect((await dealsOf(member.userId, teamId, id))[0]).toMatchObject({
      phase: "talking",
      lostReason: null,
    });
    expect(
      (await entriesOf(db, id)).filter((row) => row.kind === "deal_phase"),
    ).toEqual([
      expect.objectContaining({ to_value: "lost", body: "Zu teuer" }),
      expect.objectContaining({ to_value: "talking", body: null }),
    ]);
  });

  it("add up exactly by phase, for the team and for oneself", async () => {
    const { lead, member, teamId } = await fullTeam(db, "Sums");
    as(lead);
    const id = idIn(await api.create(COMPANY), "customer");
    for (const [amountCents, phase, ownerId] of [
      [10, "new", lead.userId],
      [20, "new", member.userId],
      [null, "new", member.userId],
      [99_999_999_999, "won", member.userId],
      [100_000_000_000, "won", null],
    ])
      idIn(
        await api.addDeal(id, { title: "D", amountCents, phase, ownerId }),
        "deal",
      );
    expect(await dealTotals(lead.userId, teamId, false)).toEqual({
      new: { count: 3, cents: 30 },
      talking: { count: 0, cents: 0 },
      offer: { count: 0, cents: 0 },
      won: { count: 2, cents: 199_999_999_999 },
      lost: { count: 0, cents: 0 },
    });
    expect(await dealTotals(member.userId, teamId, true)).toMatchObject({
      new: { count: 2, cents: 20 },
      won: { count: 1, cents: 99_999_999_999 },
    });
    // The list shows what is still open, not what was won.
    expect((await api.search({})).customers).toEqual([
      expect.objectContaining({ openDeals: 3, openCents: 30 }),
    ]);
  });

  it("are listed by phase: open ones by their day, settled ones latest first", async () => {
    const { lead } = await fullTeam(db, "Order");
    as(lead);
    const id = idIn(await api.create(COMPANY), "customer");
    for (const [title, expectedOn] of [
      ["ohne Tag", null],
      ["spät", "2027-05-01"],
      ["früh", "2027-01-01"],
    ])
      idIn(await api.addDeal(id, { title, expectedOn }), "deal");
    const first = idIn(await api.addDeal(id, { title: "zuerst" }), "deal");
    const second = idIn(await api.addDeal(id, { title: "danach" }), "deal");
    await api.changeDeal(first, { phase: "won" });
    await api.changeDeal(second, { phase: "won" });

    const titles = async (query: string) =>
      (await api.deals(query)).deals.map((one) => one.title);
    expect(await titles("?phase=new&limit=10")).toEqual([
      "früh",
      "spät",
      "ohne Tag",
    ]);
    expect(await titles("?phase=new&limit=2")).toEqual(["früh", "spät"]);
    expect(await titles("?phase=won&limit=10")).toEqual(["danach", "zuerst"]);
    expect(await titles("?phase=new&limit=10&mine=1")).toEqual([]);
    for (const query of ["", "?phase=vip&limit=10", "?phase=new&limit=5000"])
      expect(await api.deals(query), query).toMatchObject({ status: 400 });
  });
});

describe("the history", () => {
  it("takes notes and calls of the past, each in one's own name", async () => {
    const { lead, admin, member } = await fullTeam(db, "Entries");
    as(member);
    const id = idIn(await api.create(COMPANY), "customer");
    expect(
      await api.write(id, { ...NOTE, happenedOn: dayAfter(today(), 1) }),
    ).toMatchObject({ status: 400, error: "not_yet" });
    const mine = idIn(
      await api.write(id, { ...NOTE, happenedOn: today() }),
      "entry",
    );
    as(lead);
    const theirs = idIn(
      await api.write(id, { ...NOTE, fromAi: true, actorId: member.userId }),
      "entry",
    );
    const rows = await entriesOf(db, id);
    expect(rows.find((row) => row.id === theirs)).toMatchObject({
      actor_id: lead.userId,
    });

    as(member);
    expect(await api.removeEntry(theirs)).toMatchObject({ status: 403 });
    expect(await api.removeEntry(rows[0]!.id)).toMatchObject({ status: 403 });
    expect(await api.removeEntry(mine)).toMatchObject({ deleted: true });
    as(admin);
    expect(await api.removeEntry(theirs)).toMatchObject({ deleted: true });
    expect((await entriesOf(db, id)).map((row) => row.kind)).toEqual([
      "created",
    ]);
  });

  it("goes on from the last entry shown", async () => {
    const { lead } = await fullTeam(db, "Older");
    const { customerHistory } =
      await import("../src/lib/teams/customer-history");
    as(lead);
    const id = idIn(await api.create(COMPANY), "customer");
    for (let index = 1; index <= 34; index += 1)
      idIn(
        await api.write(id, {
          ...NOTE,
          body: `Notiz ${index}`,
          happenedOn: index % 2 ? "2026-01-05" : "2026-01-04",
        }),
        "entry",
      );
    const first = await customerHistory(lead.userId, id);
    expect(first.entries).toHaveLength(30);
    expect(first.more).toBe(true);
    const last = first.entries.at(-1)!;
    const rest = await api.older(
      id,
      `?day=${last.happenedOn}&position=${last.position}`,
    );
    expect(rest.more).toBe(false);
    const all = [...first.entries, ...rest.entries];
    expect(new Set(all.map((one) => one.id)).size).toBe(35);
    expect(all[0]!.kind).toBe("created");
    expect(all[1]!.body).toBe("Notiz 33");
    expect(all.at(-1)!.body).toBe("Notiz 2");
    expect(await api.older(id, "?day=gestern&position=1")).toMatchObject({
      status: 400,
    });
  });
});

describe("a task about a customer", () => {
  it("names them and their deal, and lets go of both together", async () => {
    const { lead, member, teamId } = await fullTeam(db, "About");
    as(lead);
    const one = idIn(await api.create(COMPANY), "customer");
    const two = idIn(
      await api.create({ ...COMPANY, name: "Andere AG" }),
      "customer",
    );
    const offer = idIn(await api.addDeal(one, { title: "Dach" }), "deal");
    const id = idIn(
      await api.addTask({
        title: "Angebot schreiben",
        assigneeId: member.userId,
        about: { customerId: one, dealId: offer },
      }),
      "task",
    );
    expect((await loadTask(member.userId, teamId, id))!.task.about).toEqual({
      customerId: one,
      customerName: "Muster GmbH",
      dealId: offer,
      dealTitle: "Dach",
    });
    expect(
      await listTasks(member.userId, teamId, { customerId: one, done: false }),
    ).toEqual([expect.objectContaining({ id, customer: "Muster GmbH" })]);

    as(member);
    expect(
      await api.changeTask(id, { about: { customerId: two } }),
    ).toMatchObject({ status: 200 });
    const moved = await loadTask(member.userId, teamId, id);
    expect(moved!.task.about).toEqual({
      customerId: two,
      customerName: "Andere AG",
      dealId: null,
      dealTitle: null,
    });
    expect(eventText(moved!.history.at(-1)!)).toBe(
      "hat die Zuordnung zum Kunden geändert",
    );
    // Something else changes: the customer stays.
    await api.changeTask(id, { title: "Angebot prüfen" });
    expect((await loadTask(member.userId, teamId, id))!.task).toMatchObject({
      title: "Angebot prüfen",
      about: { customerId: two },
    });
    await api.changeTask(id, { about: null });
    expect((await loadTask(member.userId, teamId, id))!.task.about).toBeNull();
    // A deal of somebody else's in the same team is refused as well.
    expect(
      await api.changeTask(id, { about: { customerId: two, dealId: offer } }),
    ).toMatchObject({ status: 404 });
  });
});
