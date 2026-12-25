import { randomUUID } from "node:crypto";
import Stripe from "stripe";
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
import {
  addMember,
  seedPerson,
  startTeam,
  storeSubscription,
  teamRow,
} from "./helpers/team-hub";

// Seats and money: what a lead can book, how seats of a running subscription
// are changed, what the webhook makes of it, and which invoices count. The
// plans are switched on as after the release. Stripe is a recorder; nothing
// here reaches it.

const PRICE = { team: "price_test_team", business: "price_test_business" };

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  person: null as { userId: string; email: string } | null,
  /** The customer's subscriptions, as Stripe lists them. */
  listed: [] as unknown[],
  /** What subscriptions.retrieve answers, by id. */
  subscriptions: new Map<string, unknown>(),
  configurations: [] as { id: string; metadata: Record<string, string> }[],
  portalFails: false,
  calls: [] as { method: string; args: unknown[] }[],
}));

vi.hoisted(() => {
  process.env.STRIPE_SECRET_KEY = "dummy-stripe-key-for-tests";
  process.env.STRIPE_WEBHOOK_SECRET = "dummy-webhook-secret-for-tests";
  process.env.STRIPE_PRICE_PRO = "price_test_pro";
});

vi.mock("server-only", () => ({}));
vi.mock("../src/lib/billing/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/billing/config")>()),
  TEAM_PLANS_PUBLIC: true,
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
          user: { id: holder.person.userId, email: holder.person.email },
          identity: holder.person,
        }
      : null,
}));
vi.mock("../src/lib/billing/stripe", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/lib/billing/stripe")>();
  const real = new Stripe("dummy-stripe-key-for-tests");
  const record =
    <T>(method: string, answer: (...args: never[]) => T) =>
    async (...args: unknown[]) => {
      holder.calls.push({ method, args });
      return answer(...(args as never[]));
    };
  const prices = [
    ["price_test_pro", "pro"],
    ["price_test_team", "team"],
    ["price_test_business", "business"],
  ] as const;
  return {
    ...actual,
    // The lookup by key is the existing path; here it finds both prices.
    resolvePriceId: async (plan: string) =>
      prices.find(([, name]) => name === plan)?.[0] ?? null,
    stripe: () => ({
      webhooks: real.webhooks,
      customers: {
        create: record("customers.create", () => ({
          id: `cus_${holder.person!.userId.slice(0, 8)}`,
        })),
        retrieve: record("customers.retrieve", (id: string) => ({
          id,
          invoice_settings: {
            footer: "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.",
          },
        })),
        update: record("customers.update", () => ({})),
      },
      subscriptions: {
        list: record("subscriptions.list", () => ({ data: holder.listed })),
        retrieve: async (id: string) => {
          const found = holder.subscriptions.get(id);
          if (!found) throw new Error(`no such subscription ${id}`);
          return found;
        },
      },
      prices: {
        retrieve: record("prices.retrieve", (id: string) => {
          const plan = prices.find(([price]) => price === id)?.[1];
          return {
            id,
            product: `prod_${plan}`,
            lookup_key: plan ? `osirus_${plan}_monthly_eur` : "other",
            currency: "eur",
            recurring: { interval: "month" },
          };
        }),
      },
      checkout: {
        sessions: {
          create: record("checkout.create", () => ({
            url: "https://checkout.stripe.test/s",
          })),
        },
      },
      billingPortal: {
        configurations: {
          list: record("configurations.list", () => ({
            data: holder.configurations,
          })),
          create: record(
            "configurations.create",
            (input: { metadata: Record<string, string> }) => {
              const made = { id: "bpc_seats", metadata: input.metadata };
              holder.configurations.push(made);
              return made;
            },
          ),
        },
        sessions: {
          create: record("portal.create", () => {
            if (holder.portalFails) throw new Error("portal is not available");
            return { url: "https://billing.stripe.test/p" };
          }),
        },
      },
    }),
  };
});

const checkoutRoute = await import("../src/app/api/billing/checkout/route");
const portalRoute = await import("../src/app/api/billing/portal/route");
const webhookRoute = await import("../src/app/api/billing/webhook/route");
const { forgetSeatPortalConfiguration } =
  await import("../src/lib/billing/seats");
const { quotaStatusFor } = await import("../src/lib/billing/enforce");
const { MAX_TEAM_SEATS } = await import("../src/lib/billing/config");

const signer = new Stripe("dummy-stripe-key-for-tests");
let db: TestDatabase;
let created = 1_790_000_000;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);

afterAll(async () => {
  await db?.close();
  for (const name of [
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "STRIPE_PRICE_PRO",
  ])
    delete process.env[name];
});

beforeEach(() => {
  holder.person = null;
  holder.listed = [];
  holder.subscriptions.clear();
  holder.configurations = [];
  holder.portalFails = false;
  holder.calls = [];
  forgetSeatPortalConfiguration();
});

const as = (person: TestIdentity & { email: string }) => {
  holder.person = person;
};

const post = (path: string, body?: unknown) =>
  new Request(`https://osirus.test${path}`, {
    method: "POST",
    headers: {
      origin: "https://osirus.test",
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const checkout = (body: unknown) =>
  checkoutRoute.POST(post("/api/billing/checkout", body));

const call = (method: string) =>
  holder.calls.find((entry) => entry.method === method)?.args[0] as
    Record<string, unknown> | undefined;

const methods = () => holder.calls.map((entry) => entry.method);

/** A subscription as Stripe describes it. */
const running = (
  input: {
    id?: string;
    price?: string;
    plan?: string;
    seats?: number;
    status?: string;
    customer?: string;
    cancelAtPeriodEnd?: boolean;
    cancelAt?: number;
  } = {},
) => ({
  id: input.id ?? "sub_team",
  object: "subscription",
  customer: input.customer ?? "cus_team",
  status: input.status ?? "active",
  cancel_at_period_end: input.cancelAtPeriodEnd ?? false,
  cancel_at: input.cancelAt ?? null,
  metadata: {},
  items: {
    object: "list",
    data: [
      {
        id: "si_team",
        quantity: input.seats ?? 3,
        price: {
          id: input.price ?? PRICE.team,
          metadata: { osirus_plan: input.plan ?? "team" },
        },
        current_period_end: 1_800_000_000,
      },
    ],
  },
});

async function deliver(type: string, object: unknown) {
  const payload = JSON.stringify({
    id: `evt_${randomUUID().replaceAll("-", "")}`,
    object: "event",
    type,
    created: ++created,
    data: { object },
  });
  const header = signer.webhooks.generateTestHeaderString({
    payload,
    secret: "dummy-webhook-secret-for-tests",
  });
  const response = await webhookRoute.POST(
    new Request("https://osirus.test/api/billing/webhook", {
      method: "POST",
      headers: { "stripe-signature": header },
      body: payload,
    }),
  );
  return (await response.json()) as Record<string, unknown>;
}

describe("booking seats", () => {
  it("opens a checkout with one price and the seats as its quantity", async () => {
    const lead = await seedPerson(db, "LeaBook");
    await startTeam(db, lead);
    as(lead);

    const response = await checkout({ plan: "business", seats: 5 });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      url: "https://checkout.stripe.test/s",
      trialDays: 0,
    });
    const session = call("checkout.create")!;
    expect(session).toMatchObject({
      mode: "subscription",
      line_items: [{ price: PRICE.business, quantity: 5 }],
      currency: "eur",
      metadata: { userId: lead.userId, plan: "business" },
      success_url:
        "https://osirus.test/app/team/plan?billing=success&session_id={CHECKOUT_SESSION_ID}",
      cancel_url: "https://osirus.test/app/team/plan?billing=cancelled",
    });
    expect(session.subscription_data).toEqual({
      metadata: { userId: lead.userId, plan: "business" },
    });
  });

  it("answers a request for fewer than two seats with a sentence, before Stripe", async () => {
    const lead = await seedPerson(db, "LeaTooFew");
    await startTeam(db, lead);
    as(lead);

    for (const body of [
      { plan: "team", seats: 1 },
      { plan: "team", seats: 0 },
      { plan: "business", seats: -3 },
      { plan: "team" },
    ]) {
      const response = await checkout(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "too_few_seats",
        message: "Team und Business gibt es ab 2 Plätzen.",
      });
    }
    const tooMany = await checkout({ plan: "team", seats: MAX_TEAM_SEATS + 1 });
    expect(await tooMany.json()).toMatchObject({ error: "too_many_seats" });
    expect(holder.calls).toEqual([]);
  });

  it("is for the person who leads a team", async () => {
    const lead = await seedPerson(db, "LeaLeads");
    const admin = await seedPerson(db, "AdamLeads");
    const nobody = await seedPerson(db, "NiemandLeads");
    const teamId = await startTeam(db, lead, { seats: 3 });
    await addMember(db, lead, teamId, admin, "admin");

    as(nobody);
    const without = await checkout({ plan: "team", seats: 3 });
    as(admin);
    const byAdmin = await checkout({ plan: "team", seats: 3 });

    expect(without.status).toBe(409);
    expect(await without.json()).toMatchObject({
      error: "not_the_lead",
      message: "Leg zuerst dein Team an, dann kannst du Plätze buchen.",
    });
    expect(byAdmin.status).toBe(409);
    expect(await byAdmin.json()).toMatchObject({
      message: "Plätze bucht, wer das Team leitet.",
    });
    expect(holder.calls).toEqual([]);
  });

  it("never books fewer seats than the team has members", async () => {
    const lead = await seedPerson(db, "LeaBelow");
    const teamId = await startTeam(db, lead, { seats: 4 });
    for (const name of ["AnnaBelow", "BenBelow"])
      await addMember(db, lead, teamId, await seedPerson(db, name));
    as(lead);

    const response = await checkout({ plan: "team", seats: 2 });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "seats_below_members",
      message:
        "Dein Team hat 3 Mitglieder. Entferne zuerst jemanden oder buche mindestens 3 Plätze.",
    });
    expect(holder.calls).toEqual([]);
  });
});

describe("changing a running subscription", () => {
  const withTeam = async (label: string) => {
    const lead = await seedPerson(db, `Lea${label}`);
    const teamId = await startTeam(db, lead, { seats: 3 });
    as(lead);
    return { lead, teamId };
  };

  it("hands more seats to Stripe's portal to confirm, and starts no second subscription", async () => {
    await withTeam("More");
    holder.listed = [running({ seats: 3 })];

    const response = await checkout({ plan: "team", seats: 6 });

    expect(await response.json()).toEqual({
      url: "https://billing.stripe.test/p",
      trialDays: 0,
    });
    expect(call("portal.create")).toMatchObject({
      configuration: "bpc_seats",
      return_url: "https://osirus.test/app/team/plan",
      flow_data: {
        type: "subscription_update_confirm",
        subscription_update_confirm: {
          subscription: "sub_team",
          items: [{ id: "si_team", price: PRICE.team, quantity: 6 }],
        },
        after_completion: {
          type: "redirect",
          redirect: {
            return_url: "https://osirus.test/app/team/plan?plaetze=geaendert",
          },
        },
      },
    });
    expect(methods()).not.toContain("checkout.create");
  });

  it("sets the portal up once, for both plans, from two seats on", async () => {
    await withTeam("Once");
    holder.listed = [running({ seats: 3 })];

    await checkout({ plan: "team", seats: 4 });
    // A second instance of the app finds the one that exists.
    forgetSeatPortalConfiguration();
    await checkout({ plan: "business", seats: 4 });

    expect(
      methods().filter((method) => method === "configurations.create"),
    ).toHaveLength(1);
    expect(call("configurations.create")).toMatchObject({
      features: {
        subscription_cancel: { enabled: true, mode: "at_period_end" },
        invoice_history: { enabled: true },
        payment_method_update: { enabled: true },
        subscription_update: {
          enabled: true,
          default_allowed_updates: ["price", "quantity"],
          proration_behavior: "always_invoice",
          trial_update_behavior: "end_trial",
          products: ["team", "business"].map((plan) => ({
            product: `prod_${plan}`,
            prices: [PRICE[plan as keyof typeof PRICE]],
            adjustable_quantity: {
              enabled: true,
              minimum: 2,
              maximum: MAX_TEAM_SEATS,
            },
          })),
        },
      },
    });
  });

  it("turns a personal plan into the team's instead of billing twice", async () => {
    await withTeam("Convert");
    holder.listed = [
      running({ price: "price_test_pro", plan: "pro", seats: 1 }),
    ];

    const response = await checkout({ plan: "team", seats: 2 });

    expect(response.status).toBe(200);
    expect(call("portal.create")).toMatchObject({
      flow_data: {
        subscription_update_confirm: {
          items: [{ id: "si_team", price: PRICE.team, quantity: 2 }],
        },
      },
    });

    // When Stripe cannot change it, the person learns the way around.
    holder.portalFails = true;
    const refused = await checkout({ plan: "team", seats: 2 });
    expect(refused.status).toBe(503);
    expect(((await refused.json()) as { message: string }).message).toMatch(
      /Dein Plan Pro lässt sich gerade nicht umstellen, es wurde nichts geändert/,
    );
    expect(methods()).not.toContain("checkout.create");
  });

  it("says why seats cannot be changed now, without touching the subscription", async () => {
    await withTeam("Refuse");
    for (const [listed, error] of [
      [[running({ seats: 3 })], "nothing_to_change"],
      [[running({ status: "past_due" })], "payment_open"],
      [[running({ status: "incomplete" })], "payment_open"],
      [[running({ cancelAtPeriodEnd: true })], "subscription_cancelled"],
      [[running({ cancelAt: 1_800_000_000 })], "subscription_cancelled"],
      [[running(), running({ id: "sub_other" })], "subscription_unclear"],
      [
        [running({ price: "price_other_product", plan: "something" })],
        "subscription_unclear",
      ],
    ] as const) {
      holder.listed = [...listed];
      const response = await checkout({ plan: "team", seats: 3 });
      expect(response.status, error).toBe(409);
      const body = (await response.json()) as Record<string, string>;
      expect(body.error).toBe(error);
      expect(body.message, error).toMatch(/[.!]$/);
    }
    expect(methods()).not.toContain("portal.create");
    expect(methods()).not.toContain("checkout.create");
  });

  it("leaves the personal plans as they were: no change through checkout", async () => {
    const person = await seedPerson(db, "PaulPersonal");
    await storeSubscription(db, person.userId, { plan: "pro", seats: 1 });
    as(person);
    holder.listed = [
      running({ price: "price_test_pro", plan: "pro", seats: 1 }),
    ];

    const response = await checkout({ plan: "developer", seats: 9 });

    // No price for Developer in this file's environment is 503; with one,
    // the running subscription is 409. Neither opens anything.
    expect([409, 503]).toContain(response.status);
    expect(methods()).not.toContain("checkout.create");
    expect(methods()).not.toContain("portal.create");
  });
});

describe("the customer portal", () => {
  it("offers a team its seats and its way back, a person the default portal", async () => {
    const lead = await seedPerson(db, "LeaPortal");
    const person = await seedPerson(db, "PaulPortal");
    await startTeam(db, lead, { seats: 3 });
    await storeSubscription(db, person.userId, { plan: "pro", seats: 1 });

    as(lead);
    expect((await portalRoute.POST(post("/api/billing/portal"))).status).toBe(
      200,
    );
    const forTeam = call("portal.create");
    holder.calls = [];
    as(person);
    expect((await portalRoute.POST(post("/api/billing/portal"))).status).toBe(
      200,
    );
    const forPerson = call("portal.create");

    expect(forTeam).toMatchObject({
      configuration: "bpc_seats",
      return_url: "https://osirus.test/app/team/plan",
    });
    expect(forPerson).toEqual({
      customer: `cus_${person.userId.slice(0, 8)}`,
      return_url: "https://osirus.test/app",
    });
  });
});

describe("the webhook", () => {
  const plan = async (person: TestIdentity) =>
    (await quotaStatusFor(person.userId)).plan;

  /** Deliver the subscription as it is at Stripe now. */
  const now = (
    lead: TestIdentity,
    state: Parameters<typeof running>[0],
    type = "customer.subscription.updated",
  ) => {
    const id = `sub_${lead.userId.slice(0, 8)}`;
    const subscription = running({
      ...state,
      id,
      customer: `cus_${lead.userId.slice(0, 8)}`,
    });
    (subscription.metadata as Record<string, string>).userId = lead.userId;
    holder.subscriptions.set(id, subscription);
    return deliver(type, subscription);
  };

  it("keeps plan, seats and state of the team in step with Stripe", async () => {
    const lead = await seedPerson(db, "LeaHook");
    const member = await seedPerson(db, "MiaHook");
    const teamId = await startTeam(db, lead);

    // Bought: the team opens with its seats.
    expect(
      await now(lead, { seats: 3 }, "customer.subscription.created"),
    ).toMatchObject({ handled: true, plan: "team" });
    expect(await teamRow(db, teamId)).toMatchObject({
      plan: "team",
      seats: 3,
      state: "active",
    });
    await addMember(db, lead, teamId, member);
    expect(await plan(member)).toBe("team");

    // More seats, then the larger plan.
    await now(lead, { seats: 8 });
    expect(await teamRow(db, teamId)).toMatchObject({ seats: 8 });
    await now(lead, { seats: 8, price: PRICE.business, plan: "business" });
    expect(await teamRow(db, teamId)).toMatchObject({
      plan: "business",
      seats: 8,
    });
    expect(await plan(member)).toBe("business");

    // A payment fails: closed for everyone until it is made up.
    await now(lead, { seats: 8, status: "past_due" });
    expect(await teamRow(db, teamId)).toMatchObject({ state: "payment_due" });
    expect([await plan(lead), await plan(member)]).toEqual(["free", "free"]);
    await now(lead, { seats: 8 });
    expect(await plan(member)).toBe("team");

    // Cancelled to the end of the period, then over.
    await now(lead, { seats: 8, cancelAtPeriodEnd: true });
    expect(await teamRow(db, teamId)).toMatchObject({
      state: "active",
      cancel_at_period_end: true,
    });
    await now(
      lead,
      { seats: 8, status: "canceled" },
      "customer.subscription.deleted",
    );
    expect(await teamRow(db, teamId)).toMatchObject({
      state: "ended",
      subscription_live: false,
    });
    expect(await plan(member)).toBe("free");
  });

  it("reads a cancellation in either of the two ways Stripe states it", async () => {
    const lead = await seedPerson(db, "LeaFlexible");
    const teamId = await startTeam(db, lead);

    await now(lead, { seats: 2, cancelAt: 1_800_000_000 });
    expect((await teamRow(db, teamId)).cancel_at_period_end).toBe(true);

    await now(lead, { seats: 2 });
    expect((await teamRow(db, teamId)).cancel_at_period_end).toBe(false);

    // An end after further paid periods is not the end of this one.
    await now(lead, { seats: 2, cancelAt: 1_900_000_000 });
    expect((await teamRow(db, teamId)).cancel_at_period_end).toBe(false);
  });

  it("keeps a team closed whose subscription has one seat", async () => {
    const lead = await seedPerson(db, "LeaOneSeat");
    const teamId = await startTeam(db, lead);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await now(lead, { seats: 1 }, "customer.subscription.created");

    expect(await teamRow(db, teamId)).toMatchObject({
      seats: 1,
      state: "too_few_seats",
    });
    expect(await plan(lead)).toBe("free");
    expect(warn).toHaveBeenCalledWith(
      "stripe webhook: fewer seats than the plan is sold with",
      expect.objectContaining({ plan: "team", quantity: 1 }),
    );
    warn.mockRestore();

    await now(lead, { seats: 2 });
    expect(await teamRow(db, teamId)).toMatchObject({ state: "active" });
    expect(await plan(lead)).toBe("team");
  });

  it("does not let an older event take back newer seats", async () => {
    const lead = await seedPerson(db, "LeaOrder");
    const teamId = await startTeam(db, lead);
    await now(lead, { seats: 5 });
    created -= 100;

    await now(lead, { seats: 2 });
    created += 200;

    expect(await teamRow(db, teamId)).toMatchObject({ seats: 5 });
  });
});

describe("the models' share of a team invoice", () => {
  const line = (price: string, amount: number, quantity: number) => ({
    amount,
    quantity,
    parent: {
      type: "subscription_item_details",
      subscription_item_details: { subscription: "sub_inv" },
    },
    pricing: { price_details: { price } },
  });
  const invoice = (
    customer: string,
    amount: number,
    lines: ReturnType<typeof line>[],
    reason = "subscription_cycle",
  ) => ({
    id: `in_${randomUUID()}`,
    status: "paid",
    customer,
    amount_paid: amount,
    currency: "eur",
    billing_reason: reason,
    parent: {
      type: "subscription_details",
      subscription_details: { subscription: "sub_inv" },
    },
    lines: { has_more: false, data: lines },
  });

  it("is recorded from the whole invoice, up to the seats it bills for", async () => {
    const lead = await seedPerson(db, "LeaInvoice");
    await storeSubscription(db, lead.userId, { seats: 5 });
    const customer = `cus_${lead.userId.slice(0, 8)}`;

    // Five seats at 30 EUR.
    const month = invoice(customer, 15_000, [line(PRICE.team, 15_000, 5)]);
    expect(await deliver("invoice.paid", month)).toMatchObject({
      handled: true,
    });
    // Two more seats for half a month: 7 seats' rest less 5 seats' rest.
    const more = invoice(
      customer,
      3_000,
      [line(PRICE.team, 10_500, 7), line(PRICE.team, -7_500, 5)],
      "subscription_update",
    );
    expect(await deliver("invoice.paid", more)).toMatchObject({
      handled: true,
    });
    // From Pro to three seats: only the plan that is billed counts.
    const converted = invoice(
      customer,
      7_500,
      [line(PRICE.team, 9_000, 3), line("price_test_pro", -1_500, 1)],
      "subscription_update",
    );
    expect(await deliver("invoice.paid", converted)).toMatchObject({
      handled: true,
    });

    const rows = await db.raw<{ plan: string; amount_paid_cents: number }>(
      `select plan, amount_paid_cents from osirus.provider_funding
        where stripe_invoice_id = any($1::text[]) order by amount_paid_cents desc`,
      [[month.id, more.id, converted.id]],
    );
    expect(rows).toEqual([
      { plan: "team", amount_paid_cents: 15_000 },
      { plan: "team", amount_paid_cents: 7_500 },
      { plan: "team", amount_paid_cents: 3_000 },
    ]);
  });

  it("is refused for an amount the seats cannot explain", async () => {
    const lead = await seedPerson(db, "LeaTooMuch");
    await storeSubscription(db, lead.userId, { seats: 2 });
    const customer = `cus_${lead.userId.slice(0, 8)}`;

    expect(
      await deliver(
        "invoice.paid",
        invoice(customer, 6_001, [line(PRICE.team, 6_001, 2)]),
      ),
    ).toMatchObject({ handled: false, reason: "unexpected_total" });
    // A personal plan is billed once, whatever quantity a line names.
    expect(
      await deliver(
        "invoice.paid",
        invoice(customer, 4_000, [line("price_test_pro", 4_000, 2)]),
      ),
    ).toMatchObject({ handled: false, reason: "unexpected_total" });
  });
});
