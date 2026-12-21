import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { createTestDatabase, type TestDatabase } from "./helpers/pglite";

// Owner's decision 2026-12-06: per plan the margin stays, the rest of every
// payment funds a model provider. The webhook records each paid invoice's
// model share and, when switched on, moves it into the Stripe Issuing
// balance (whose card pays OpenRouter) -- once per invoice.

const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
}));

const {
  fundingSummary,
  modelShareCents,
  providerSplit,
  recordInvoiceFunding,
  settleOpenFunding,
} = await import("@/lib/billing/provider-funding");
const { handleInvoicePaid } = await import("@/lib/billing/webhook");

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);

afterAll(async () => {
  await db?.close();
  delete process.env.OSIRUS_PROVIDER_FUNDING;
});

/** An invoice line selling a Stripe price, as the API sends it. */
const line = (price: string, amount: number) => ({
  amount,
  pricing: { type: "price_details", price_details: { price, product: "p" } },
});

const invoice = (id: string, cents = 2000) => ({
  id,
  amountPaidCents: cents,
  currency: "EUR",
  userId: null,
  plan: "pro",
});

describe("the models' share of a payment", () => {
  it("is 60 % of what is left after Stripe's fee", () => {
    // 20 € - (1.5 % + 0.25 €) = 19.45 €; 60 % = 11.67 €.
    expect(modelShareCents(2000)).toBe(1167);
    expect(modelShareCents(0)).toBe(0);
  });

  it("is recorded as owed when nothing moves it automatically", async () => {
    // Arrange
    delete process.env.OSIRUS_PROVIDER_FUNDING;
    const transfer = vi.fn();

    // Act
    const first = await recordInvoiceFunding(invoice("in_manual"), {
      transfer,
    });
    const again = await recordInvoiceFunding(invoice("in_manual"), {
      transfer,
    });

    // Assert: owed, once, and no money moved.
    expect(first).toEqual({
      recorded: true,
      status: "owed",
      modelShareCents: 1167,
    });
    expect(again).toEqual({ recorded: false, reason: "duplicate" });
    expect(transfer).not.toHaveBeenCalled();
  });

  it("moves into the Issuing balance once when switched on, and keeps failures", async () => {
    // Arrange
    process.env.OSIRUS_PROVIDER_FUNDING = "stripe_issuing";
    const transfer = vi.fn(async () => ({ id: "bt_1" }));
    const broken = vi.fn(async () => {
      throw new Error("balance_transfers not enabled for this account");
    });

    // Act
    const moved = await recordInvoiceFunding(invoice("in_auto", 5000), {
      transfer,
    });
    const replay = await recordInvoiceFunding(invoice("in_auto", 5000), {
      transfer,
    });
    const failed = await recordInvoiceFunding(invoice("in_fail"), {
      transfer: broken,
    });

    // Assert
    expect(moved).toMatchObject({ recorded: true, status: "transferred" });
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(transfer).toHaveBeenCalledWith({
      amountCents: modelShareCents(5000),
      currency: "eur",
      invoiceId: "in_auto",
    });
    expect(replay).toEqual({ recorded: false, reason: "duplicate" });
    expect(failed).toMatchObject({ recorded: true, status: "failed" });
    const [row] = await db.raw<{ status: string; error: string }>(
      `select status, error from osirus.provider_funding
        where stripe_invoice_id = 'in_fail'`,
    );
    expect(row).toEqual({
      status: "failed",
      error: "balance_transfers not enabled for this account",
    });
    const summary = await fundingSummary(30);
    expect(summary.transferredCents).toBe(modelShareCents(5000));
    expect(summary.failedCents).toBe(1167);
    expect(summary.owedCents).toBe(1167);
  });
});

describe("invoice.paid", () => {
  it("records the payment of the customer's user once, and lets Stripe retry a failure", async () => {
    // Arrange
    const claimed = new Set<string>();
    const recordFunding = vi.fn(async () => ({
      recorded: true,
      status: "owed",
    }));
    const deps = {
      claimEvent: async (id: string) =>
        claimed.has(id) ? false : (claimed.add(id), true),
      releaseEvent: async (id: string) => {
        claimed.delete(id);
      },
      userIdForCustomer: async () => "user-1",
      planForPrice: async (priceId: string) =>
        priceId === "price_dev" ? "developer" : null,
      recordFunding,
    };
    const event = {
      id: "evt_1",
      type: "invoice.paid",
      data: {
        object: {
          id: "in_42",
          customer: "cus_1",
          amount_paid: 5000,
          currency: "eur",
          lines: { data: [line("price_dev", 5000)] },
        },
      },
    } as unknown as Stripe.Event;

    // Act
    const first = await handleInvoicePaid(event, deps);
    const duplicate = await handleInvoicePaid(event, deps);
    const failing = await handleInvoicePaid(
      { ...event, id: "evt_2" } as Stripe.Event,
      {
        ...deps,
        recordFunding: async () => {
          throw new Error("db down");
        },
      },
    ).catch((error: Error) => error.message);

    // Assert
    expect(first).toEqual({ handled: true, status: "owed" });
    expect(recordFunding).toHaveBeenCalledWith({
      id: "in_42",
      amountPaidCents: 5000,
      currency: "eur",
      userId: "user-1",
      plan: "developer",
    });
    expect(duplicate).toEqual({ handled: false, reason: "duplicate_event" });
    expect(failing).toBe("db down");
    expect(claimed.has("evt_2")).toBe(false);
  });
});

describe("which part of a paid invoice funds the models", () => {
  const plans: Record<string, string> = {
    price_pro: "pro",
    price_u100: "ultra_100",
  };
  const deps = (
    recordFunding: (invoice: unknown) => Promise<{ recorded: boolean }>,
  ) => ({
    claimEvent: async () => true,
    releaseEvent: async () => undefined,
    userIdForCustomer: async () => "user-1",
    planForPrice: async (priceId: string) => plans[priceId] ?? null,
    recordFunding,
  });
  const paid = (id: string, amountPaid: number, lines: unknown[]) =>
    ({
      id: `evt_${id}`,
      type: "invoice.paid",
      data: {
        object: {
          id,
          customer: "cus_1",
          amount_paid: amountPaid,
          currency: "eur",
          lines: { data: lines },
        },
      },
    }) as unknown as Stripe.Event;

  it("funds nothing for an invoice that sold no Osirus plan", async () => {
    // Arrange
    const recordFunding = vi.fn(async () => ({ recorded: true }));

    // Act
    const result = await handleInvoicePaid(
      paid("in_shop", 9900, [line("price_tshirt", 9900)]),
      deps(recordFunding),
    );

    // Assert
    expect(result).toEqual({ handled: false, reason: "not_osirus" });
    expect(recordFunding).not.toHaveBeenCalled();
  });

  it("takes the plan the invoice sold and only its Osirus part", async () => {
    // Arrange
    const recordFunding = vi.fn(async () => ({ recorded: true }));

    // Act: an upgrade with its proration, and a mixed invoice.
    await handleInvoicePaid(
      paid("in_upgrade", 9000, [
        line("price_pro", -1000),
        line("price_u100", 10000),
      ]),
      deps(recordFunding),
    );
    await handleInvoicePaid(
      paid("in_mixed", 15000, [
        line("price_u100", 10000),
        line("price_tshirt", 5000),
      ]),
      deps(recordFunding),
    );

    // Assert
    expect(recordFunding).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ amountPaidCents: 9000, plan: "ultra_100" }),
    );
    expect(recordFunding).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ amountPaidCents: 10000, plan: "ultra_100" }),
    );
  });
});

describe("settling what the owner topped up by hand", () => {
  it("counts every open share however old, and closes them all", async () => {
    // Arrange: one share from two months ago is still open.
    delete process.env.OSIRUS_PROVIDER_FUNDING;
    await recordInvoiceFunding(invoice("in_old"), null);
    await db.raw(
      `update osirus.provider_funding
          set created_at = now() - interval '60 days'
        where stripe_invoice_id = 'in_old'`,
    );
    const before = await fundingSummary(30);

    // Act
    const settled = await settleOpenFunding(new Date("2026-12-16T12:00:00Z"));
    const after = await fundingSummary(30);

    // Assert
    expect(before.openCents).toBe(before.owedCents + before.failedCents + 1167);
    expect(settled).toEqual({ rows: 3, cents: before.openCents });
    expect(after.openCents).toBe(0);
    const ids = await db.raw<{ transfer_id: string }>(
      `select distinct transfer_id from osirus.provider_funding
        where stripe_invoice_id in ('in_old', 'in_manual', 'in_fail')`,
    );
    expect(ids).toEqual([{ transfer_id: "manual:2026-12-16" }]);
  });
});

describe("splitting an open amount between the providers", () => {
  it("follows where the models ran this week", () => {
    expect(providerSplit(10000, { openrouter: 30, unorouter: 10 })).toEqual({
      openrouterCents: 7500,
      unorouterCents: 2500,
    });
  });

  it("sends everything to OpenRouter before anything ran", () => {
    expect(providerSplit(1167, { openrouter: 0, unorouter: 0 })).toEqual({
      openrouterCents: 1167,
      unorouterCents: 0,
    });
  });
});
