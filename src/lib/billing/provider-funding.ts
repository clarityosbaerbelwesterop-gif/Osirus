import "server-only";
import type Stripe from "stripe";
import { querySystem } from "@/lib/db/client";
import {
  isPaidPlan,
  isTeamPlan,
  BILLING_CONFIG,
  MODEL_SHARE_OF_NET,
  netRevenueEur,
} from "./config";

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
  | {
      recorded: false;
      reason: "duplicate" | "nothing_paid" | "unsupported_invoice";
    }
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
    /** Team plans: the seats this invoice bills for. */
    seats?: number;
  },
  deps: FundingDeps | null,
): Promise<FundingOutcome> {
  if (!(invoice.amountPaidCents > 0))
    return { recorded: false, reason: "nothing_paid" };
  if (
    !isPaidPlan(invoice.plan) ||
    invoice.currency.toLowerCase() !== "eur" ||
    !invoice.id ||
    !Number.isSafeInteger(invoice.amountPaidCents) ||
    invoice.amountPaidCents >
      BILLING_CONFIG.plans[invoice.plan].monthlyPriceEur *
        100 *
        (isTeamPlan(invoice.plan) ? Math.max(1, invoice.seats ?? 1) : 1)
  )
    return { recorded: false, reason: "unsupported_invoice" };
  const share = modelShareCents(invoice.amountPaidCents);
  const inserted = await querySystem<{ stripe_invoice_id: string }>(
    `insert into osirus.provider_funding
       (stripe_invoice_id, user_id, plan, amount_paid_cents, currency,
        model_share_cents, status, unorouter_cents)
     values ($1, $2::uuid, $3, $4, $5, $6, 'owed', $7)
     on conflict (stripe_invoice_id) do nothing
     returning stripe_invoice_id`,
    [
      invoice.id,
      invoice.userId,
      invoice.plan,
      invoice.amountPaidCents,
      invoice.currency.toLowerCase(),
      share,
      Math.floor(share / 2),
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
    if (!transfer.id.trim()) throw new Error("Missing transfer ID");
    await querySystem(
      `update osirus.provider_funding
          set status = 'transferred', transfer_id = $2, error = null,
              updated_at = now()
        where stripe_invoice_id = $1`,
      [invoice.id, transfer.id || null],
    );
    return { recorded: true, status: "transferred", modelShareCents: share };
  } catch {
    await querySystem(
      `update osirus.provider_funding
          set status = 'failed', error = $2, updated_at = now()
        where stripe_invoice_id = $1`,
      [invoice.id, "transfer_unconfirmed"],
    ).catch(() => undefined);
    return { recorded: true, status: "failed", modelShareCents: share };
  }
}

export type FundingSummary = {
  providers: Record<
    FundingProvider,
    { allocated: number; confirmed: number; open: number }
  >;
  mode: FundingMode;
  shareCents: number;
  transferredCents: number;
  owedCents: number;
  failedCents: number;
};

/** The last `days` days of model shares, for the owner overview. */
export async function fundingSummary(days: number): Promise<FundingSummary> {
  const rows = await querySystem<{
    status: string;
    cents: string | number | null;
  }>(
    `select status, coalesce(sum(model_share_cents), 0) as cents
       from osirus.provider_funding
      where currency='eur' and unorouter_cents is not null and created_at > now() - make_interval(days => $1::int)
      group by status`,
    [days],
  );
  const by = (status: string) =>
    Number(rows.find((row) => row.status === status)?.cents ?? 0);
  const transferredCents = by("transferred");
  const owedCents = by("owed");
  const failedCents = by("failed");
  return {
    providers: await providerBalances(),
    mode: fundingMode(),
    shareCents: transferredCents + owedCents + failedCents,
    transferredCents,
    owedCents,
    failedCents,
  };
}

export type FundingProvider = "openrouter" | "unorouter";

// Receipt totals never expire. Rolling a payment out of the 30-day view
// must not erase a provider's outstanding budget.
const totals = `with allocations as (
  select coalesce(sum(unorouter_cents),0) as uno,
         coalesce(sum(model_share_cents-unorouter_cents),0) as other
    from osirus.provider_funding where currency='eur' and unorouter_cents is not null
), balances as (
  select p.provider, case when p.provider='unorouter' then uno else other end as allocated,
         coalesce((select sum(amount_cents) from osirus.provider_receipts r where r.provider=p.provider),0) as confirmed
    from allocations cross join (values ('openrouter'),('unorouter')) p(provider)
)`;

async function providerBalances() {
  const rows = await querySystem<{
    provider: FundingProvider;
    allocated: string;
    confirmed: string;
  }>(totals + " select * from balances");
  function balance(provider: FundingProvider) {
    const row = rows.find((item) => item.provider === provider);
    const allocated = Number(row?.allocated ?? 0),
      confirmed = Number(row?.confirmed ?? 0);
    return { allocated, confirmed, open: allocated - confirmed };
  }
  return { openrouter: balance("openrouter"), unorouter: balance("unorouter") };
}

/** Records an existing purchase. No payment is triggered by this call. */
export async function recordReceipt(input: {
  provider: FundingProvider;
  receipt: string;
  amountCents: number;
  userId: string;
}) {
  const rows = await querySystem(
    totals +
      `
 insert into osirus.provider_receipts(provider, receipt, amount_cents, prior_cents, recorded_by)
 select provider, $2, $3::integer, confirmed, $4::uuid from balances
 where provider=$1 and allocated-confirmed >= $3::integer and $3::integer > 0
 on conflict do nothing returning provider`,
    [input.provider, input.receipt.trim(), input.amountCents, input.userId],
  );
  return rows.length === 1;
}
