import type { Route } from "next";
import Link from "next/link";
import {
  planById,
  PLANS,
  PRICE_TAX_NOTE,
  type PlanId,
} from "@/components/marketing/plans";
import { QuotaBarsLive } from "@/components/motion/quota-bars";
import {
  MIN_TEAM_SEATS,
  SEAT_PRICE_EUR,
  TEAM_PLAN_LABEL,
  TEAM_PLANS,
  type TeamPlan,
} from "@/lib/billing/team-plans";
import {
  ManageSubscriptionButton,
  PlanCheckoutButton,
} from "./plan-checkout-button";

/** What the account has right now, as the settings page reads it. */
export type CurrentPlanInfo = {
  /** Plan label ("Pro", "Free"), or null without any plan. */
  label: string | null;
  status: string | null;
  periodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** No subscription ever: the first Pro subscription starts with a free week. */
  trialEligible: boolean;
  /** A billing account exists, so the customer portal can open. */
  canManage: boolean;
  /** The person's seat in a team that is paid for. */
  seat?: { teamName: string; plan: TeamPlan; lead: boolean } | null;
  /** This person is offered the plans per seat. */
  teamPlansOffered?: boolean;
};

/** Subscription states that still bill or can bill again. */
const LIVE_STATUSES = new Set([
  "active",
  "trialing",
  "past_due",
  "unpaid",
  "incomplete",
  "paused",
]);

const dateDe = (iso: string) =>
  new Date(iso).toLocaleDateString("de-DE", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Europe/Berlin",
  });

/** Four paid plans. Prices stay off the public landing page. */
export function PlanCards({ proTrial = false }: { proTrial?: boolean }) {
  return (
    <div className="plan-offer">
      <p className="plan-tax">{PRICE_TAX_NOTE}</p>
      <ul className="price-grid">
        {PLANS.map((plan) => (
          <li key={plan.id} className="price-card">
            <h3>{plan.name}</h3>
            <p className="price-amount">
              {plan.price} <span>/ Monat</span>
            </p>
            {proTrial && plan.id === "pro" ? (
              <p className="price-trial">Die ersten 7 Tage kostenlos</p>
            ) : null}
            {/* The free plan runs on free models; every paid plan adds the
                premium ones, in Agents, Bots and Code. */}
            <p className="price-feature">
              Top-Modelle für jede Antwort in Agents, Bots und Code
            </p>
            <PlanCheckoutButton planId={plan.id} planName={plan.name} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The plans for a company: named here, booked in the team hub. */
export function TeamPlanTeaser() {
  return (
    <p className="plan-tax">
      Für Firmen:{" "}
      {TEAM_PLANS.map(
        (plan) => `${TEAM_PLAN_LABEL[plan]} ${SEAT_PRICE_EUR[plan]} €`,
      ).join(", ")}{" "}
      je Platz und Monat, ab {MIN_TEAM_SEATS} Plätzen.{" "}
      <Link href={"/app/team" as Route}>Team anlegen</Link>
    </p>
  );
}

/** What the person's seat has to do with the plan shown above it. */
function SeatNote({
  seat,
  label,
}: {
  seat: NonNullable<CurrentPlanInfo["seat"]>;
  label: string | null;
}) {
  const own = label !== TEAM_PLAN_LABEL[seat.plan];
  return (
    <p className="plan-tax">
      {own
        ? `Dein Platz im Team „${seat.teamName}“ bringt ${TEAM_PLAN_LABEL[seat.plan]} mit. Für dich gilt der größere Plan, das ist dein eigener.`
        : seat.lead
          ? `Der Plan deines Teams „${seat.teamName}“. Er gilt für jedes Mitglied auf einem Platz.`
          : `Aus deinem Platz im Team „${seat.teamName}“. Bezahlt wird er vom Team.`}{" "}
      <Link href={"/app/team/plan" as Route}>Plan des Teams ansehen</Link>
    </p>
  );
}

export function CurrentPlan({ current }: { current: CurrentPlanInfo }) {
  const { label, status, periodEnd, seat } = current;
  let detail = "";
  // A seat someone else pays for has no dates of this person's own.
  if (seat && !seat.lead && label === TEAM_PLAN_LABEL[seat.plan]) detail = "";
  else if (label && periodEnd && status === "trialing")
    detail = `Kostenlose Testphase bis ${dateDe(periodEnd)}.`;
  else if (label && periodEnd && current.cancelAtPeriodEnd)
    detail = `Gekündigt, läuft bis ${dateDe(periodEnd)}.`;
  else if (label && periodEnd && status === "active")
    detail = `Verlängert sich am ${dateDe(periodEnd)}.`;
  else if (status === "past_due")
    detail = "Die letzte Zahlung ist offen. Bitte Zahlungsmethode prüfen.";
  return (
    <div className="plan-current">
      <p>
        Aktueller Plan: <strong>{label ?? "Kein Plan aktiv"}</strong>
        {detail ? ` · ${detail}` : ""}
      </p>
      {seat ? <SeatNote seat={seat} label={label} /> : null}
      <div className="plan-current-actions">
        {current.canManage ? <ManageSubscriptionButton /> : null}
        <Link className="plan-cancel-link" href="/kuendigen">
          Verträge hier kündigen
        </Link>
      </div>
    </div>
  );
}

/**
 * The plan someone chose before signing in, first on the page: one click
 * from the payment. With a running subscription it says where plans change.
 */
export function ChosenPlan({
  id,
  current,
}: {
  id: PlanId;
  current: CurrentPlanInfo;
}) {
  const plan = planById(id)!;
  const running = current.status !== null && LIVE_STATUSES.has(current.status);
  if (running && current.label === plan.name) return null;
  const trial = id === "pro" && current.trialEligible;
  return (
    <section
      className="card settings-group plan-chosen"
      aria-labelledby="chosen-heading"
    >
      <h2 id="chosen-heading">Dein gewählter Plan: {plan.name}</h2>
      {running ? (
        <>
          <p>
            Du hast schon ein Abo
            {current.label ? ` (${current.label})` : ""}. Zu {plan.name}{" "}
            wechselst du im Kundenportal; so läuft nie ein zweites daneben.
          </p>
          <div>
            <ManageSubscriptionButton />
          </div>
        </>
      ) : (
        <>
          <p>
            {trial
              ? `Die ersten 7 Tage sind kostenlos, danach ${plan.price} im Monat. Monatlich kündbar.`
              : `${plan.price} im Monat, monatlich kündbar.`}
          </p>
          <div>
            <PlanCheckoutButton planId={id} planName={plan.name} chosen />
          </div>
          <p className="plan-tax">Bezahlt wird über Stripe. {PRICE_TAX_NOTE}</p>
        </>
      )}
    </section>
  );
}

export function PlanSection({ current }: { current: CurrentPlanInfo }) {
  return (
    <section className="card settings-group" aria-labelledby="plan-heading">
      <h2 id="plan-heading">Plan</h2>
      <CurrentPlan current={current} />
      <QuotaBarsLive showNote />
      {current.status && LIVE_STATUSES.has(current.status) ? (
        // A second checkout would start a second subscription next to the
        // running one (both bill). Changes go through the portal.
        <p className="plan-tax">
          Planwechsel, Zahlungsart und Kündigung laufen über „Abo verwalten“.
        </p>
      ) : current.seat ? (
        <details className="plan-extra">
          <summary>Zusätzlich einen eigenen Plan buchen</summary>
          <PlanCards proTrial={current.trialEligible} />
        </details>
      ) : (
        <PlanCards proTrial={current.trialEligible} />
      )}
      {current.teamPlansOffered && !current.seat ? <TeamPlanTeaser /> : null}
    </section>
  );
}

const timeDe = (iso: string) =>
  new Date(iso).toLocaleString("de-DE", {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Berlin",
  });

/**
 * Shown in Chat and Code only while the free tier is on and its quota is
 * empty: when it refills, or upgrading now.
 */
export function FreeQuotaPanel({
  availableAt,
}: {
  availableAt: string | null;
}) {
  return (
    <section className="quota-offer" aria-labelledby="quota-offer-title">
      <h2 id="quota-offer-title">
        Dein kostenloses Kontingent ist aufgebraucht.
      </h2>
      <div className="quota-choice">
        <p>
          {availableAt
            ? `Wieder verfügbar ab ${timeDe(availableAt)} Uhr`
            : "Wieder verfügbar, sobald sich das Zeitfenster erneuert"}
        </p>
        <p>oder jetzt upgraden.</p>
      </div>
      <PlanCards />
    </section>
  );
}
