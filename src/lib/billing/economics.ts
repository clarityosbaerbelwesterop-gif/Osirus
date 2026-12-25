import "server-only";
import { querySystem } from "@/lib/db/client";
import { unoRouterOnly } from "@/lib/env";
import { ownerEmailList } from "@/lib/gateway/owners";
import {
  daysOfCreditLeft,
  MIN_FUNDED_USD,
  openRouterCredit,
  type ProviderCredit,
  unoRouterCredit,
} from "@/lib/gateway/provider-credit";
import { sendMail } from "@/lib/mail/send";
import { notify } from "@/lib/product/notifications";
import {
  BILLING_CONFIG,
  BUDGET_DERIVATION,
  MODEL_SHARE_OF_NET,
  isTeamPlan,
  netRevenueEur,
  PAID_PLANS,
  PERSONAL_PLANS,
  TEAM_PLANS,
  type PaidPlan,
  type TeamPlan,
} from "./config";

// The owner's economics (decision 2026-12-02): what the subscriptions bring
// in, the share the models may spend (MODEL_SHARE_OF_NET), the OpenRouter
// credit that pays them, and what the caches saved. Shown to owners in
// Settings → Modelle; the scheduler warns them before the credit runs out.

/** Warn when the credit lasts fewer days than this at last week's spend. */
export const LOW_CREDIT_DAYS = 7;

/** OpenRouter spend in USD over the last `days` days (paid models only). */
/** The balances Osirus pays paid models from. */
export type CreditProvider = "openrouter" | "unorouter";

const readCredit = (provider: CreditProvider) =>
  (provider === "unorouter" ? unoRouterCredit() : openRouterCredit()).catch(
    () => null,
  );

export async function providerSpendUsd(
  days: number,
  provider: CreditProvider = "openrouter",
): Promise<number> {
  const rows = await querySystem<{ spent: string | number | null }>(
    `select coalesce(sum(coalesce(
              (response_metadata->>'providerCostUsd')::numeric,
              estimated_cost_usd)), 0) as spent
       from osirus.model_calls
      where provider = $2
        and model not like '%:free'
        and status = 'completed'
        and created_at > now() - make_interval(days => $1::int)
        and coalesce(response_metadata->>'cached', 'false') <> 'true'`,
    [days, provider],
  );
  return Number(rows[0]?.spent ?? 0);
}

/**
 * UnoRouter's subscriptions (pricing page, 2026-12-08): the price buys
 * twice its amount in credit, delivered weekly; a week's credit does not
 * carry over. Pay-as-you-go credit never expires.
 */
export const UNOROUTER_PLANS = [
  { name: "Scale", monthlyUsd: 100, weeklyCreditUsd: 50 },
  { name: "Pro", monthlyUsd: 50, weeklyCreditUsd: 25 },
  { name: "Starter", monthlyUsd: 20, weeklyCreditUsd: 10 },
] as const;

export type UnoRouterPlanAdvice = {
  /** The subscription a week of spend uses up in full; null: top up instead. */
  plan: (typeof UNOROUTER_PLANS)[number]["name"] | null;
  monthlyUsd: number;
  /** Credit per month above what it costs, when it is used up every week. */
  savedMonthlyUsd: number;
};

/**
 * The largest subscription whose weekly credit last week's spend would
 * have used up (a week's leftover is lost). Below the smallest: top up as
 * needed, the balance keeps (pure).
 */
export function unoRouterPlanAdvice(spentWeekUsd: number): UnoRouterPlanAdvice {
  const plan = UNOROUTER_PLANS.find(
    (candidate) => spentWeekUsd >= candidate.weeklyCreditUsd,
  );
  return plan
    ? {
        plan: plan.name,
        monthlyUsd: plan.monthlyUsd,
        savedMonthlyUsd: plan.monthlyUsd,
      }
    : { plan: null, monthlyUsd: 0, savedMonthlyUsd: 0 };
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

type PersonalPlan = Exclude<PaidPlan, TeamPlan>;

/** How many people pay for each plan of one person now. */
export async function activeSubscriptions(): Promise<
  Record<PersonalPlan, number>
> {
  const rows = await querySystem<{ plan: string; count: string | number }>(
    `select plan, count(distinct user_id) as count
       from osirus.billing_subscriptions
      where plan is not null and status = any($1::text[])
      group by plan`,
    [[...BILLING_CONFIG.entitledStatuses]],
  );
  const counts = Object.fromEntries(
    PERSONAL_PLANS.map((plan) => [plan, 0]),
  ) as Record<PersonalPlan, number>;
  for (const row of rows)
    if ((PERSONAL_PLANS as readonly string[]).includes(row.plan))
      counts[row.plan as PersonalPlan] = Number(row.count) || 0;
  return counts;
}

/** How many seats of each team plan are paid for now. */
export async function activeSeats(): Promise<Record<TeamPlan, number>> {
  const rows = await querySystem<{ plan: string; count: string | number }>(
    `select plan, sum(quantity) as count
       from osirus.billing_subscriptions
      where plan = any($1::text[]) and status = any($2::text[])
      group by plan`,
    [[...TEAM_PLANS], [...BILLING_CONFIG.entitledStatuses]],
  );
  const counts: Record<TeamPlan, number> = { team: 0, business: 0 };
  for (const row of rows)
    if (isTeamPlan(row.plan)) counts[row.plan] = Number(row.count) || 0;
  return counts;
}

/** What is paid for now: subscriptions of people, seats of teams. */
async function paidUnits(): Promise<Record<PaidPlan, number>> {
  const [subscriptions, seats] = await Promise.all([
    activeSubscriptions(),
    activeSeats(),
  ]);
  return { ...subscriptions, ...seats };
}

const round = (value: number, step = 0.01) => Math.round(value / step) * step;
const ceilTo = (value: number, step: number) =>
  Math.ceil(value / step - 1e-9) * step;

export type Economics = {
  /** UnoRouter is the only model source: OpenRouter's figures are left out. */
  unoRouterOnly: boolean;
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
  /** UnoRouter's balance (UNOROUTER_ACCESS_TOKEN), spend and subscription. */
  uno: {
    credit: ProviderCredit | null;
    spentWeekUsd: number;
    daysLeft: number | null;
    advice: UnoRouterPlanAdvice;
  };
};

/** The monthly money flow from subscriptions to model credit (pure). */
export function moneyFlow(
  counts: Record<PersonalPlan, number> & Partial<Record<TeamPlan, number>>,
) {
  let revenueEur = 0;
  let netEur = 0;
  for (const plan of PAID_PLANS) {
    const price = BILLING_CONFIG.plans[plan].monthlyPriceEur;
    const units = counts[plan] ?? 0;
    revenueEur += units * price;
    netEur += units * netRevenueEur(price);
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
  const [
    counts,
    credit,
    spentWeekUsd,
    spentMonthUsd,
    savings,
    funding,
    unoCredit,
    unoSpentWeekUsd,
  ] = await Promise.all([
    paidUnits(),
    readCredit("openrouter"),
    providerSpendUsd(7),
    providerSpendUsd(30),
    cacheSavings(30),
    import("./provider-funding")
      .then(({ fundingSummary }) => fundingSummary(30))
      .catch(() => null),
    readCredit("unorouter"),
    providerSpendUsd(7, "unorouter"),
  ]);
  const flow = moneyFlow(counts);
  return {
    plans: PAID_PLANS.map((plan) => ({
      plan,
      label: isTeamPlan(plan)
        ? `${BILLING_CONFIG.plans[plan].label}-Platz`
        : BILLING_CONFIG.plans[plan].label,
      count: counts[plan],
      priceEur: BILLING_CONFIG.plans[plan].monthlyPriceEur,
    })),
    ...flow,
    /** OpenRouter is out of use: its rows would only ask for a key. */
    unoRouterOnly: unoRouterOnly(),
    credit,
    spentWeekUsd,
    spentMonthUsd,
    daysLeft: credit
      ? daysOfCreditLeft(credit.remainingUsd, spentWeekUsd)
      : null,
    savings,
    topUp: topUpAdvice(spentWeekUsd, flow.modelBudgetUsd),
    funding,
    uno: {
      credit: unoCredit,
      spentWeekUsd: unoSpentWeekUsd,
      daysLeft: unoCredit
        ? daysOfCreditLeft(unoCredit.remainingUsd, unoSpentWeekUsd)
        : null,
      advice: unoRouterPlanAdvice(unoSpentWeekUsd),
    },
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
  provider?: CreditProvider;
}) {
  const empty = input.remainingUsd <= MIN_FUNDED_USD;
  const days =
    input.daysLeft === null ? null : Math.max(0, Math.floor(input.daysLeft));
  if (input.provider === "unorouter") {
    const advice = unoRouterPlanAdvice(input.spentWeekUsd);
    return {
      title: empty
        ? "UnoRouter-Guthaben aufgebraucht: seine Modelle sind aus"
        : `UnoRouter-Guthaben reicht noch ${days === 1 ? "etwa 1 Tag" : `etwa ${days} Tage`}`,
      body:
        `Stand: ${usd(input.remainingUsd)}, Verbrauch der letzten 7 Tage: ${usd(input.spentWeekUsd)}. ` +
        (empty
          ? "Bis zur Aufladung antworten die übrigen Anbieter. "
          : "Ist es aufgebraucht, antworten nur noch die übrigen Anbieter. ") +
        "Lade bei UnoRouter unter Billing auf (Karte oder Krypto, verfällt nicht)" +
        (advice.plan
          ? ` oder nimm das Abo ${advice.plan} (${usd(advice.monthlyUsd)} im Monat, doppeltes Guthaben, wöchentlich gutgeschrieben)`
          : "") +
        ". Nach einer Aufladung schaltet Osirus seine Modelle innerhalb von zehn Minuten selbst wieder frei.",
    };
  }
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
 * LOW_CREDIT_DAYS days (or is used up), tells the owners once a day by
 * e-mail. The day's alert is recorded as an operator-only notification so it
 * goes out once; no product surface shows it (OPERATOR_ONLY_KINDS), and the
 * owners read the balance under Einstellungen → Modelle.
 */
export async function checkProviderCredit(
  now = new Date(),
  provider: CreditProvider = "openrouter",
): Promise<CreditCheck> {
  const credit = await readCredit(provider);
  if (!credit)
    return {
      checked: false,
      low: false,
      daysLeft: null,
      notified: 0,
      mailed: false,
    };
  const [spentWeekUsd, counts] = await Promise.all([
    providerSpendUsd(7, provider),
    paidUnits().catch(() => null),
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
    provider,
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
        // OpenRouter's key stays as it was before UnoRouter's existed.
        dedupeKey:
          provider === "openrouter"
            ? `provider-credit-low:${day}`
            : `provider-credit-low:${provider}:${day}`,
      },
    );
    if (created) notified += 1;
  }
  // One e-mail a day: only when today's alert was new.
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
