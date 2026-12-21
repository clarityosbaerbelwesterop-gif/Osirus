import "server-only";
import type Stripe from "stripe";
import { querySystem } from "@/lib/db/client";
import { MODEL_SHARE_OF_NET, netRevenueEur } from "./config";

// Passing the models' share of every payment on to the providers (owner's
// decision 2026-12-06). Stripe cannot pay OpenRouter directly; what it can do
// is move money from the Stripe balance (customer payments) into the Issuing
// balance, which funds a virtual card that OpenRouter charges for credit.
// With OSIRUS_PROVIDER_FUNDING=stripe_issuing (Stripe Issuing and its
// Balance Transfer API activated for the account), each paid invoice moves
// its model share there automatically, once (idempotent per invoice).
// Otherwise the share is recorded as owed and shown to the owner.

export type FundingMode = "stripe_issuing" | "manual";

export function fundingMode(): FundingMode {
  return process.env.OSIRUS_PROVIDER_FUNDING === "stripe_issuing"
    ? "stripe_issuing"
    : "manual";
}

/** The model share of a paid amount in cents (pure; EUR prices). */
export function modelShareCents(amountPaidCents: number) {
  if (!(amountPaidCents > 0)) return 0;
  const net = netRevenueEur(amountPaidCents / 100);
  return Math.max(0, Math.round(net * MODEL_SHARE_OF_NET * 100));
}

export type FundingDeps = {
  /** Stripe's raw request, for the Balance Transfer API (private beta). */
  transfer(input: {
    amountCents: number;
    currency: string;
    invoiceId: string;
  }): Promise<{ id: string }>;
};

export function stripeFundingDeps(client: Stripe): FundingDeps {
  return {
    async transfer({ amountCents, currency, invoiceId }) {
      const result = (await client.rawRequest(
        "POST",
        "/v1/balance_transfers",
        {
          amount: amountCents,
          currency,
          source_balance: { type: "payments" },
          destination_balance: { type: "issuing" },
          description: `Osirus: Modellanteil ${invoiceId}`,
        },
        { idempotencyKey: `osirus-provider-funding-${invoiceId}` },
      )) as { id?: unknown };
      return { id: String(result?.id ?? "") };
    },
  };
}

export type FundingOutcome =
  | { recorded: false; reason: "duplicate" | "nothing_paid" }
  | {
      recorded: true;
      status: "owed" | "transferred" | "failed";
      modelShareCents: number;
    };

/**
 * One paid invoice: record its model share and, when automatic funding is
 * on, move it into the Issuing balance. Never throws: money that could not
 * be moved stays recorded as failed (or owed) for the owner.
 */
export async function recordInvoiceFunding(
  invoice: {
    id: string;
    amountPaidCents: number;
    currency: string;
    userId: string | null;
    plan: string | null;
  },
  deps: FundingDeps | null,
): Promise<FundingOutcome> {
  if (!(invoice.amountPaidCents > 0))
    return { recorded: false, reason: "nothing_paid" };
  const share = modelShareCents(invoice.amountPaidCents);
  const inserted = await querySystem<{ stripe_invoice_id: string }>(
    `insert into osirus.provider_funding
       (stripe_invoice_id, user_id, plan, amount_paid_cents, currency,
        model_share_cents, status)
     values ($1, $2::uuid, $3, $4, $5, $6, 'owed')
     on conflict (stripe_invoice_id) do nothing
     returning stripe_invoice_id`,
    [
      invoice.id,
      invoice.userId,
      invoice.plan,
      invoice.amountPaidCents,
      invoice.currency.toLowerCase(),
      share,
    ],
  );
  if (!inserted.length) return { recorded: false, reason: "duplicate" };
  if (fundingMode() !== "stripe_issuing" || !deps || share <= 0)
    return { recorded: true, status: "owed", modelShareCents: share };
  try {
    const transfer = await deps.transfer({
      amountCents: share,
      currency: invoice.currency.toLowerCase(),
      invoiceId: invoice.id,
    });
    await querySystem(
      `update osirus.provider_funding
          set status = 'transferred', transfer_id = $2, error = null,
              updated_at = now()
        where stripe_invoice_id = $1`,
      [invoice.id, transfer.id || null],
    );
    return { recorded: true, status: "transferred", modelShareCents: share };
  } catch (error) {
    await querySystem(
      `update osirus.provider_funding
          set status = 'failed', error = $2, updated_at = now()
        where stripe_invoice_id = $1`,
      [
        invoice.id,
        (error instanceof Error ? error.message : "transfer_failed").slice(
          0,
          300,
        ),
      ],
    ).catch(() => undefined);
    return { recorded: true, status: "failed", modelShareCents: share };
  }
}

export type FundingSummary = {
  mode: FundingMode;
  shareCents: number;
  transferredCents: number;
  owedCents: number;
  failedCents: number;
  /** Not yet with a provider, however old: owed plus failed. */
  openCents: number;
};

/** The last `days` days of model shares, for the owner overview. */
export async function fundingSummary(days: number): Promise<FundingSummary> {
  const [rows, open] = await Promise.all([
    querySystem<{ status: string; cents: string | number | null }>(
      `select status, coalesce(sum(model_share_cents), 0) as cents
         from osirus.provider_funding
        where created_at > now() - make_interval(days => $1::int)
        group by status`,
      [days],
    ),
    querySystem<{ cents: string | number | null }>(
      `select coalesce(sum(model_share_cents), 0) as cents
         from osirus.provider_funding
        where status in ('owed', 'failed')`,
    ),
  ]);
  const by = (status: string) =>
    Number(rows.find((row) => row.status === status)?.cents ?? 0);
  const transferredCents = by("transferred");
  const owedCents = by("owed");
  const failedCents = by("failed");
  return {
    mode: fundingMode(),
    shareCents: transferredCents + owedCents + failedCents,
    transferredCents,
    owedCents,
    failedCents,
    openCents: Number(open[0]?.cents ?? 0),
  };
}

/**
 * The owner topped the providers up by hand: every open share counts as
 * passed on. Returns what was closed.
 */
export async function settleOpenFunding(now = new Date()) {
  const rows = await querySystem<{ model_share_cents: number }>(
    `update osirus.provider_funding
        set status = 'transferred', transfer_id = $1, error = null,
            updated_at = now()
      where status in ('owed', 'failed')
      returning model_share_cents`,
    [`manual:${now.toISOString().slice(0, 10)}`],
  );
  return {
    rows: rows.length,
    cents: rows.reduce((sum, row) => sum + Number(row.model_share_cents), 0),
  };
}

export { providerSplit } from "./provider-funding-split";
