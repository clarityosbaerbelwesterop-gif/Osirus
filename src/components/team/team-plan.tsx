import type { Route } from "next";
import Link from "next/link";
import { PRICE_TAX_NOTE } from "@/components/marketing/plans";
import {
  SEAT_PRICE_EUR,
  TEAM_PLAN_LABEL,
  type TeamPlan,
} from "@/lib/billing/team-plans";
import { canManage, type TeamView } from "@/lib/teams/types";
import { euros, longDate, seatCount, seatUse } from "@/lib/teams/words";
import { ManageSubscriptionButton } from "../settings/plan-checkout-button";
import { SeatBooking } from "./seat-booking";
import { SeatsChanged } from "./seats-changed";
import { DissolveTeam, TeamName } from "./team-settings";

/** Where the subscription stands, in one line. */
function standing(team: TeamView) {
  if (!team.plan) return "Noch keine Plätze gebucht.";
  const label = TEAM_PLAN_LABEL[team.plan];
  if (team.state === "ended") return `${label} · beendet`;
  const amount = team.subscriptionLive
    ? ` · ${euros(team.seats * SEAT_PRICE_EUR[team.plan])} im Monat`
    : "";
  return `${label} · ${seatCount(team.seats)}${amount}`;
}

export function TeamPlanView({
  team,
  leadName,
  offered,
  canPay,
  canOpenPortal,
  ownPlan,
  changed,
  chosen,
  points,
}: {
  team: TeamView;
  leadName: string;
  /** This person may book team plans. */
  offered: boolean;
  /** Payment is set up on this server. */
  canPay: boolean;
  /** The lead has a billing account at Stripe. */
  canOpenPortal: boolean;
  /** The label of a personal plan this person pays for besides the seat. */
  ownPlan: string | null;
  /** Back from Stripe after changing seats. */
  changed: boolean;
  /** The plan this person chose on the pricing page. */
  chosen?: TeamPlan | null;
  points: Record<TeamPlan, string[]>;
}) {
  const lead = team.me.role === "owner";
  const booking = lead && canPay && (offered || team.subscriptionLive);
  return (
    <>
      {changed ? <SeatsChanged /> : null}
      <section
        className="card settings-group"
        aria-labelledby="team-plan-heading"
      >
        <h2 id="team-plan-heading">Plan</h2>
        <div className="plan-current">
          <p>
            <strong>{standing(team)}</strong>
          </p>
          {team.plan && team.state !== "ended" ? (
            <p>
              {seatUse(team.members, team.seats)}
              {team.subscriptionLive && team.periodEnd
                ? team.cancelAtPeriodEnd
                  ? ` · gekündigt, läuft bis ${longDate(team.periodEnd)}`
                  : ` · verlängert sich am ${longDate(team.periodEnd)}`
                : ""}
            </p>
          ) : null}
          {lead ? null : (
            <p>
              Das Team leitet {leadName}: Plätze, Rechnungen und Zahlung laufen
              dort. Dein Platz bringt dir den vollen Plan mit.
            </p>
          )}
          {lead && canPay && canOpenPortal && team.subscriptionLive ? (
            <div className="plan-current-actions">
              <ManageSubscriptionButton />
              <Link className="plan-cancel-link" href="/kuendigen">
                Verträge hier kündigen
              </Link>
            </div>
          ) : null}
        </div>
        {ownPlan ? (
          <p className="notice">
            {lead
              ? `Du hast zurzeit den Plan ${ownPlan} für dich allein. Buchst du Plätze, wird daraus der Plan deines Teams; du zahlst nicht doppelt.`
              : `Dein eigener Plan ${ownPlan} läuft neben dem Team weiter. Für dich gilt der größere von beiden. Brauchst du ihn nicht mehr, kündige ihn unter „Einstellungen“.`}
          </p>
        ) : null}
      </section>
      {lead ? (
        <section
          className="card settings-group"
          aria-labelledby="team-seats-heading"
        >
          <h2 id="team-seats-heading">
            {team.subscriptionLive
              ? "Plätze oder Plan ändern"
              : "Plätze buchen"}
          </h2>
          {booking ? (
            <>
              <SeatBooking
                // The form starts from what is booked now.
                key={`${team.plan}:${team.seats}:${team.members}`}
                plan={team.plan}
                chosen={chosen}
                seats={team.seats}
                members={team.members}
                running={team.subscriptionLive}
                points={points}
              />
              <p className="plan-tax">
                {team.subscriptionLive
                  ? "Stripe zeigt dir vor der Bestätigung, was die Änderung kostet. Mehr Plätze zahlst du anteilig sofort; bei weniger Plätzen wird der Rest des Monats mit der nächsten Rechnung verrechnet."
                  : "Monatlich kündbar, bezahlt wird über Stripe."}{" "}
                {PRICE_TAX_NOTE}
              </p>
            </>
          ) : (
            <p className="subtle">
              {canPay
                ? "Team und Business sind gerade nicht buchbar."
                : "Die Buchung ist gerade nicht verfügbar. Bitte versuch es später noch einmal."}
            </p>
          )}
        </section>
      ) : null}
      {canManage(team.me.role) ? (
        <section
          className="card settings-group"
          aria-labelledby="team-name-heading"
        >
          <h2 id="team-name-heading">Team</h2>
          <TeamName key={team.name} name={team.name} />
          {lead ? (
            team.subscriptionLive ? (
              <p className="subtle">
                Auflösen kannst du das Team, sobald das Abo beendet ist.
                Kündigen geht über „Abo und Rechnungen verwalten“.
              </p>
            ) : (
              <DissolveTeam name={team.name} />
            )
          ) : (
            <p className="subtle">
              Verlassen kannst du das Team unter{" "}
              <Link href={"/app/team/members" as Route}>Mitglieder</Link> bei
              deinem Namen.
            </p>
          )}
        </section>
      ) : null}
    </>
  );
}
