import type { Route } from "next";
import Link from "next/link";
import {
  MIN_TEAM_SEATS,
  SEAT_PRICE_EUR,
  TEAM_PLAN_LABEL,
  TEAM_PLANS,
  usageComparedToPro,
} from "@/lib/billing/config";
import { cloudAgentsAtOnce } from "@/lib/cloud-agents/limits";
import { liveLimits } from "@/lib/live/limits";
import { PRICE_TAX_NOTE } from "./plans";

/** The two plans for a company on the pricing page, priced per seat. */
export function TeamPricing({ unreleased = false }: { unreleased?: boolean }) {
  return (
    <section aria-labelledby="team-pricing-heading">
      <h2 id="team-pricing-heading">Für Firmen: Team und Business</h2>
      {unreleased ? (
        <p className="notice notice-info">
          Nur du siehst diesen Abschnitt: Team und Business sind gerade nicht
          veröffentlicht.
        </p>
      ) : null}
      <p>
        Ein Abo für alle, die bei euch arbeiten, mit gemeinsamen Aufgaben: Ist
        jemand weg, arbeitet die KI daran weiter und hinterlässt Berichte. Jede
        Person hat außerdem ihren eigenen, privaten Bereich in Osirus.{" "}
        <Link href={"/hilfe/blog/team" as Route}>So funktioniert es</Link>.
      </p>
      <ul className="price-grid pricing-grid" aria-label="Pläne für Firmen">
        {TEAM_PLANS.map((plan) => (
          <li key={plan} className="price-card">
            <h3>{TEAM_PLAN_LABEL[plan]}</h3>
            <p className="price-amount">
              {SEAT_PRICE_EUR[plan]} € <span>/ Platz und Monat</span>
            </p>
            <ul className="pricing-points">
              <li>
                Kontingent für jedes Mitglied:{" "}
                <strong>
                  {usageComparedToPro(plan).toLocaleString("de-DE")}×
                </strong>{" "}
                von Pro
              </li>
              <li>Top-Modelle für jede Antwort in Agents, Bots und Code</li>
              <li>
                Je Mitglied bis zu {cloudAgentsAtOnce(plan)} Cloud Agents
                gleichzeitig, Live bis {liveLimits(plan).minutes} Minuten
              </li>
              <li>Eigene API-Schlüssel möglich</li>
              <li>Ab {MIN_TEAM_SEATS} Plätzen, monatlich kündbar</li>
            </ul>
            <Link
              className="btn btn-primary"
              href={`/auth/sign-up?plan=${plan}` as Route}
            >
              {TEAM_PLAN_LABEL[plan]} wählen
            </Link>
          </li>
        ))}
      </ul>
      <p className="plan-tax">
        Preise sind Endpreise je Platz. {PRICE_TAX_NOTE}
      </p>
    </section>
  );
}

/**
 * Before the release only owner accounts see the plans. A visitor without a
 * session costs no lookup, and any doubt hides the section.
 */
export async function TeamPricingForOwners() {
  const owner = await (async () => {
    const { loadAuthUser } = await import("@/lib/product/session");
    const user = await loadAuthUser();
    if (!user) return false;
    const { isOwnerUser } = await import("@/lib/gateway/owners");
    return isOwnerUser(user.id);
  })().catch(() => false);
  return owner ? <TeamPricing unreleased /> : null;
}
