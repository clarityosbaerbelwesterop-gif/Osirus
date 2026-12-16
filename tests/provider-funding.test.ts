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

const { fundingSummary, modelShareCents, recordInvoiceFunding } =
  await import("@/lib/billing/provider-funding");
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

const invoice = (id: string, cents = 2000) => ({
  id,
  amountPaidCents: cents,
  currency: "EUR",
  userId: null,
  plan: cents === 5000 ? "developer" : "pro",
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
      error: "transfer_unconfirmed",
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
      planForInvoicePrice: async () => "developer" as const,
      recordFunding,
    };
    const event = {
      id: "evt_1",
      type: "invoice.paid",
      data: {
        object: {
          id: "in_42",
          billing_reason: "subscription_cycle",
          status: "paid",
          parent: { subscription_details: { subscription: "sub_1" } },
          lines: {
            data: [
              {
                amount: 5000,
                parent: {
                  subscription_item_details: { subscription: "sub_1" },
                },
                pricing: { price_details: { price: "price_1" } },
              },
            ],
          },
          customer: "cus_1",
          amount_paid: 5000,
          currency: "eur",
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

it("reconciles receipts once per provider, keeps unpaid balances and restricts access", async () => {
  const { recordReceipt } = await import("../src/lib/billing/provider-funding");
  const { userId } = await db.seedTenant("receipt");
  const before = (await fundingSummary(30)).providers;
  const input = {
    provider: "unorouter" as const,
    receipt: "receipt-A",
    amountCents: 100,
    userId,
  };
  await recordInvoiceFunding(invoice("in_receipt"), null);
  expect(await recordReceipt(input)).toBe(true);
  expect(await recordReceipt(input)).toBe(false);
  expect(
    await recordReceipt({
      ...input,
      receipt: "receipt-B",
      amountCents: 999999,
    }),
  ).toBe(false);
  const after = (await fundingSummary(30)).providers;
  expect(after.unorouter.open).toBe(before.unorouter.open + 483);
  expect(after.openrouter.open).toBe(before.openrouter.open + 584);
  expect(
    await db.queryAs(userId, "select * from osirus.provider_receipts"),
  ).toEqual([]);
});
