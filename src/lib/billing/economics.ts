import "server-only";
import { querySystem } from "@/lib/db/client";
import { ownerEmailList } from "@/lib/gateway/owners";
import {
  daysOfCreditLeft,
  MIN_FUNDED_USD,
  openRouterCredit,
  type ProviderCredit,
} from "@/lib/gateway/provider-credit";
import { sendMail } from "@/lib/mail/send";
import { notify } from "@/lib/product/notifications";
import {
  BILLING_CONFIG,
  BUDGET_DERIVATION,
  MODEL_SHARE_OF_NET,
  netRevenueEur,
  PAID_PLANS,
  type PaidPlan,
} from "./config";

// The owner's economics (decision 2026-12-02): what the subscriptions bring
// in, the share the models may spend (MODEL_SHARE_OF_NET), the OpenRouter
// credit that pays them, and what the caches saved. Shown to owners in
// Settings → Modelle; the scheduler warns them before the credit runs out.

/** Warn when the credit lasts fewer days than this at last week's spend. */
export const LOW_CREDIT_DAYS = 7;

/** OpenRouter spend in USD over the last `days` days (paid models only). */
export async function providerSpendUsd(days: number): Promise<number> {
  const rows = await querySystem<{ spent: string | number | null }>(
    `select coalesce(sum(coalesce(
              (response_metadata->>'providerCostUsd')::numeric,
              estimated_cost_usd)), 0) as spent
       from osirus.model_calls
      where provider = 'openrouter'
        and model not like '%:free'
        and status = 'completed'
        and created_at > now() - make_interval(days => $1::int)
        and coalesce(response_metadata->>'cached', 'false') <> 'true'`,
    [days],
  );
  return Number(rows[0]?.spent ?? 0);
}

type SavingsRow = {
  cached_answers: string | number | null;
  answers_usd: string | number | null;
  prompt_usd: string | number | null;
  cached_input_tokens: string | number | null;
};

export type CacheSavings = {
  /** Answers served from the answer cache (no model call). */
  cachedAnswers: number;
  /** What those model calls would have cost, estimated. */
  answersUsd: number;
  /** What the providers' prompt caches took off input prices. */
  promptUsd: number;
  cachedInputTokens: number;
};

export async function cacheSavings(days: number): Promise<CacheSavings> {
  const rows = await querySystem<SavingsRow>(
    `select count(*) filter (where response_metadata->>'cached' = 'true')
              as cached_answers,
            coalesce(sum((response_metadata->>'savedUsd')::numeric), 0)
              as answers_usd,
            coalesce(sum((response_metadata->>'promptCacheSavedUsd')::numeric), 0)
              as prompt_usd,
            coalesce(sum((response_metadata->>'cachedInputTokens')::numeric), 0)
              as cached_input_tokens
       from osirus.model_calls
      where created_at > now() - make_interval(days => $1::int)
        and request_metadata->>'gateway' = 'true'`,
    [days],
  );
  const row = rows[0];
  return {
    cachedAnswers: Number(row?.cached_answers ?? 0),
    answersUsd: Number(row?.answers_usd ?? 0),
    promptUsd: Number(row?.prompt_usd ?? 0),
    cachedInputTokens: Number(row?.cached_input_tokens ?? 0),
  };
}

export async function activeSubscriptions(): Promise<Record<PaidPlan, number>> {
  const rows = await querySystem<{ plan: string; count: string | number }>(
    `select plan, count(distinct user_id) as count
       from osirus.billing_subscriptions
      where plan is not null and status = any($1::text[])
      group by plan`,
    [[...BILLING_CONFIG.entitledStatuses]],
  );
  const counts = Object.fromEntries(
    PAID_PLANS.map((plan) => [plan, 0]),
  ) as Record<PaidPlan, number>;
  for (const row of rows)
    if ((PAID_PLANS as readonly string[]).includes(row.plan))
      counts[row.plan as PaidPlan] = Number(row.count) || 0;
  return counts;
}

const round = (value: number, step = 0.01) => Math.round(value / step) * step;
const ceilTo = (value: number, step: number) =>
  Math.ceil(value / step - 1e-9) * step;

export type Economics = {
  /** The models' share of the last 30 days' payments, and where it went. */
  funding: import("./provider-funding").FundingSummary | null;
  plans: Array<{
    plan: PaidPlan;
    label: string;
    count: number;
    priceEur: number;
  }>;
  /** Per month, from the subscriptions active now. */
  revenueEur: number;
  netEur: number;
  modelBudgetEur: number;
  modelBudgetUsd: number;
  marginEur: number;
  credit: ProviderCredit | null;
  spentWeekUsd: number;
  spentMonthUsd: number;
  daysLeft: number | null;
  savings: CacheSavings;
  /** OpenRouter's automatic top-up: when to buy, and how much. */
  topUp: { belowUsd: number; amountUsd: number };
};

/** The monthly money flow from subscriptions to model credit (pure). */
export function moneyFlow(counts: Record<PaidPlan, number>) {
  let revenueEur = 0;
  let netEur = 0;
  for (const plan of PAID_PLANS) {
    const price = BILLING_CONFIG.plans[plan].monthlyPriceEur;
    revenueEur += counts[plan] * price;
    netEur += counts[plan] * netRevenueEur(price);
  }
  const modelBudgetEur = netEur * MODEL_SHARE_OF_NET;
  return {
    revenueEur: round(revenueEur),
    netEur: round(netEur),
    modelBudgetEur: round(modelBudgetEur),
    modelBudgetUsd: round(modelBudgetEur * BUDGET_DERIVATION.usdPerEur),
    marginEur: round(netEur - modelBudgetEur),
  };
}

/**
 * Settings for OpenRouter's automatic top-up: buy when the credit falls
 * below a week of spend (at least 5 $), a week of the subscriptions' model
 * budget each time (at least 10 $). Whole 5 $ steps.
 */
export function topUpAdvice(spentWeekUsd: number, modelBudgetUsd: number) {
  return {
    belowUsd: Math.max(5, ceilTo(spentWeekUsd, 5)),
    amountUsd: Math.max(
      10,
      ceilTo(modelBudgetUsd / BUDGET_DERIVATION.weeksPerMonth, 5),
    ),
  };
}

export async function economicsOverview(): Promise<Economics> {
  const [counts, credit, spentWeekUsd, spentMonthUsd, savings, funding] =
    await Promise.all([
      activeSubscriptions(),
      openRouterCredit().catch(() => null),
      providerSpendUsd(7),
      providerSpendUsd(30),
      cacheSavings(30),
      import("./provider-funding")
        .then(({ fundingSummary }) => fundingSummary(30))
        .catch(() => null),
    ]);
  const flow = moneyFlow(counts);
  return {
    plans: PAID_PLANS.map((plan) => ({
      plan,
      label: BILLING_CONFIG.plans[plan].label,
      count: counts[plan],
      priceEur: BILLING_CONFIG.plans[plan].monthlyPriceEur,
    })),
    ...flow,
    credit,
    spentWeekUsd,
    spentMonthUsd,
    daysLeft: credit
      ? daysOfCreditLeft(credit.remainingUsd, spentWeekUsd)
      : null,
    savings,
    topUp: topUpAdvice(spentWeekUsd, flow.modelBudgetUsd),
    funding,
  };
}

/**
 * Owner accounts with a verified owner address (OSIRUS_OWNER_EMAILS), each
 * with the first workspace they joined. The app role cannot read the
 * sign-in records; osirus.verified_owner_ids (migration 039) answers this.
 */
async function ownerRecipients() {
  const emails = ownerEmailList();
  if (!emails.length) return [];
  return querySystem<{
    user_id: string;
    organization_id: string;
    workspace_id: string;
  }>(
    `select distinct on (o.user_id) o.user_id, wm.organization_id, wm.workspace_id
       from osirus.verified_owner_ids($1::text[]) o
       join osirus.workspace_memberships wm on wm.user_id = o.user_id
      order by o.user_id, wm.created_at asc`,
    [emails],
  );
}

export type CreditCheck = {
  checked: boolean;
  low: boolean;
  daysLeft: number | null;
  notified: number;
  mailed: boolean;
};

const usd = (value: number) =>
  `${value.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;

/** The warning's words (pure, for the inbox and the e-mail alike). */
export function creditWarning(input: {
  remainingUsd: number;
  spentWeekUsd: number;
  daysLeft: number | null;
  topUp: { belowUsd: number; amountUsd: number };
}) {
  const empty = input.remainingUsd <= MIN_FUNDED_USD;
  const days =
    input.daysLeft === null ? null : Math.max(0, Math.floor(input.daysLeft));
  const title = empty
    ? "OpenRouter-Guthaben aufgebraucht: Top-Modelle sind aus"
    : `OpenRouter-Guthaben reicht noch ${days === 1 ? "etwa 1 Tag" : `etwa ${days} Tage`}`;
  const body =
    `Stand: ${usd(input.remainingUsd)}, Verbrauch der letzten 7 Tage: ${usd(input.spentWeekUsd)}. ` +
    (empty
      ? "Bis zur Aufladung antworten zahlende Kunden mit den freien Modellen. "
      : "Ist es aufgebraucht, antworten zahlende Kunden nur noch mit den freien Modellen. ") +
    `Lade Guthaben auf oder schalte bei OpenRouter unter Credits die automatische Aufladung ein (Vorschlag: unter ${usd(input.topUp.belowUsd)} um ${usd(input.topUp.amountUsd)} aufladen). ` +
    "Nach einer Aufladung schaltet Osirus die Top-Modelle innerhalb von zehn Minuten selbst wieder frei.";
  return { title, body };
}

/**
 * The scheduler's check: reads the balance and, when it lasts fewer than
 * LOW_CREDIT_DAYS days (or is used up), tells the owners once a day in the
 * inbox and by e-mail.
 */
export async function checkProviderCredit(
  now = new Date(),
): Promise<CreditCheck> {
  const credit = await openRouterCredit().catch(() => null);
  if (!credit)
    return {
      checked: false,
      low: false,
      daysLeft: null,
      notified: 0,
      mailed: false,
    };
  const [spentWeekUsd, counts] = await Promise.all([
    providerSpendUsd(7),
    activeSubscriptions().catch(() => null),
  ]);
  const daysLeft = daysOfCreditLeft(credit.remainingUsd, spentWeekUsd);
  const low =
    credit.remainingUsd <= MIN_FUNDED_USD ||
    (daysLeft !== null && daysLeft < LOW_CREDIT_DAYS);
  if (!low) return { checked: true, low, daysLeft, notified: 0, mailed: false };
  const topUp = topUpAdvice(
    spentWeekUsd,
    counts ? moneyFlow(counts).modelBudgetUsd : 0,
  );
  const warning = creditWarning({
    remainingUsd: credit.remainingUsd,
    spentWeekUsd,
    daysLeft,
    topUp,
  });
  const day = now.toISOString().slice(0, 10);
  const recipients = await ownerRecipients().catch(() => []);
  let notified = 0;
  for (const owner of recipients) {
    const created = await notify(
      {
        userId: owner.user_id,
        organizationId: owner.organization_id,
        workspaceId: owner.workspace_id,
      },
      {
        kind: "provider_credit_low",
        title: warning.title,
        body: warning.body,
        dedupeKey: `provider-credit-low:${day}`,
      },
    );
    if (created) notified += 1;
  }
  // One e-mail a day: only when today's inbox entry was new.
  let mailed = false;
  const emails = ownerEmailList();
  if (notified > 0 && emails.length) {
    const sent = await sendMail({
      to: emails,
      subject: warning.title,
      text: `${warning.body}\n\nÜbersicht: Osirus → Einstellungen → Modelle.`,
    }).catch(() => ({ sent: false as const }));
    mailed = sent.sent;
  }
  return { checked: true, low, daysLeft, notified, mailed };
}
