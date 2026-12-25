import type { Metadata, Route } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { PLANS, PRICE_TAX_NOTE } from "@/components/marketing/plans";
import {
  TeamPricing,
  TeamPricingForOwners,
} from "@/components/marketing/team-pricing";
import {
  BILLING_CONFIG,
  MIN_TEAM_SEATS,
  SEAT_PRICE_EUR,
  TEAM_PLAN_LABEL,
  TEAM_PLANS,
  TEAM_PLANS_PUBLIC,
  usageComparedToPro,
  type PaidPlan,
} from "@/lib/billing/config";
import { cloudAgentsAtOnce } from "@/lib/cloud-agents/limits";
import { liveLimits } from "@/lib/live/limits";
import { absoluteUrl } from "../site-url";

export const metadata: Metadata = {
  title: "Preise",
  description: `Osirus kostenlos nutzen oder monatlich kündbar upgraden: Pro 20 €, Developer 50 €, Ultra 100 € und Ultra 200 € im Monat.${
    TEAM_PLANS_PUBLIC ? ` Für Firmen ab ${SEAT_PRICE_EUR.team} € je Platz.` : ""
  } Zahlung über Stripe, keine automatischen Zusatzkosten.`,
  alternates: { canonical: "/preise" },
};

const PLAN_KEY: Record<(typeof PLANS)[number]["id"], PaidPlan> = {
  pro: "pro",
  developer: "developer",
  "ultra-100": "ultra_100",
  "ultra-200": "ultra_200",
};

/** The plan's usage relative to Pro, rounded to halves ("2,5×"). */
function multipleOfPro(plan: PaidPlan) {
  return `${usageComparedToPro(plan).toLocaleString("de-DE")}×`;
}

const FEATURES = [
  "Agents: Chat mit Quellen, Dateien und Fotos",
  "Bots mit eigener Rolle, Gedächtnis und eigenem Arbeitsbereich für Dateien und Code; in den bezahlten Plänen ein Cloud-Computer mit Internetzugang",
  "Code: Aufgaben im eigenen GitHub-Repository",
  "Cloud Agents: Ziel abgeben, Ergebnis abholen, auch wenn du die Seite schließt; im kostenlosen Plan eine Demo am Tag",
  "Live: Osirus bedient vor deinen Augen einen Browser in der Cloud; im kostenlosen Plan eine Demo am Tag",
  "Automationen und Verbindungen (GitHub, MCP)",
];

export default function PricingPage() {
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: "Osirus",
    description:
      "KI-Team für Chat, Bots und Code, mit Freigabe vor jeder Aktion nach außen.",
    brand: { "@type": "Organization", name: "ClarityCompassAI" },
    offers: [
      ...PLANS.map((plan) => ({
        name: plan.name,
        price: BILLING_CONFIG.plans[PLAN_KEY[plan.id]].monthlyPriceEur,
      })),
      // Per seat, and only from the smallest number of seats that is sold.
      ...(TEAM_PLANS_PUBLIC ? TEAM_PLANS : []).map((plan) => ({
        name: `${TEAM_PLAN_LABEL[plan]} (je Platz)`,
        price: SEAT_PRICE_EUR[plan],
        eligibleQuantity: {
          "@type": "QuantitativeValue",
          minValue: MIN_TEAM_SEATS,
        },
      })),
    ].map((offer) => ({
      "@type": "Offer",
      ...offer,
      priceCurrency: "EUR",
      url: absoluteUrl("/preise"),
      availability: "https://schema.org/InStock",
    })),
  };
  return (
    <article className="legal-body pricing" lang="de">
      <script
        type="application/ld+json"
        // Structured data for search; built from the same plan list.
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <h1>Preise</h1>
      <p className="security-lede">
        Kostenlos starten, jederzeit monatlich kündbar upgraden. Bezahlt wird
        über Stripe; es entstehen nie automatisch Zusatzkosten.
      </p>

      <ul className="price-grid pricing-grid" aria-label="Pläne">
        <li className="price-card">
          <h2>Kostenlos</h2>
          <p className="price-amount">
            0 € <span>/ Monat</span>
          </p>
          <ul className="pricing-points">
            <li>Agents, Bots und Code mit kostenlosen Modellen</li>
            <li>Begrenztes Kontingent, füllt sich von selbst wieder auf</li>
            <li>Keine Zahlungsdaten nötig</li>
          </ul>
          <Link className="btn btn-secondary" href="/auth/sign-up">
            Kostenlos starten
          </Link>
        </li>
        {PLANS.map((plan) => {
          const key = PLAN_KEY[plan.id];
          return (
            <li key={plan.id} className="price-card">
              <h2>{plan.name}</h2>
              <p className="price-amount">
                {plan.price} <span>/ Monat</span>
              </p>
              {key === "pro" ? (
                <p className="price-trial">
                  Die ersten {BILLING_CONFIG.proTrialDays} Tage kostenlos
                </p>
              ) : null}
              <ul className="pricing-points">
                <li>Top-Modelle für jede Antwort in Agents, Bots und Code</li>
                <li>
                  Kontingent: <strong>{multipleOfPro(key)}</strong>{" "}
                  {key === "pro" ? "(Grundmaß)" : "von Pro"}
                </li>
                <li>
                  Bis zu {cloudAgentsAtOnce(key)} Cloud Agents gleichzeitig
                </li>
                <li>Live: bis {liveLimits(key).minutes} Minuten je Sitzung</li>
                <li>Monatlich kündbar</li>
              </ul>
              <Link className="btn btn-primary" href={plan.href}>
                {plan.name} wählen
              </Link>
            </li>
          );
        })}
      </ul>
      <p className="plan-tax">
        Preise sind Endpreise. {PRICE_TAX_NOTE} Die Testphase gibt es einmal je
        Person; endet sie ohne Kündigung, beginnt das Pro-Abo.
      </p>

      {TEAM_PLANS_PUBLIC ? (
        <TeamPricing />
      ) : (
        <Suspense fallback={null}>
          <TeamPricingForOwners />
        </Suspense>
      )}

      <h2>In jedem Plan</h2>
      <ul>
        {FEATURES.map((feature) => (
          <li key={feature}>{feature}</li>
        ))}
      </ul>

      <h2>So funktioniert das Kontingent</h2>
      <p>
        Jeder Plan hat zwei Kontingente: eines für fünf Stunden und eines für
        eine Woche. Beide füllen sich laufend von selbst wieder auf. Gezählt
        werden die Modellkosten deiner Anfragen: Eine kurze Antwort eines
        schnellen Modells verbraucht wenig, eine lange Ausarbeitung eines
        Top-Modells mehr. Wie viel noch frei ist, zeigen die Balken unten in der
        Seitenleiste.
      </p>
      <p>
        Zwei Zwischenspeicher strecken jedes Kontingent: Eine Antwort, die
        Osirus für denselben Gesprächsverlauf schon geschrieben hat, kommt bis
        zu 24 Stunden aus dem Cache und zählt nicht. Der gleichbleibende Teil
        eines Gesprächs (Anweisungen und bisheriger Verlauf) wird beim
        Modellanbieter zwischengespeichert und kostet je nach Modell nur ein
        Zehntel bis die Hälfte; in langen Gesprächen und bei Code reicht das
        Kontingent dadurch ein Vielfaches weiter.
      </p>
      <p>
        Ab Pro kannst du außerdem einen eigenen API-Schlüssel hinterlegen
        (OpenRouter, Anthropic, OpenAI, xAI oder Google). Antworten über ihn
        rechnet der Anbieter direkt mit dir ab; sie zählen nicht gegen dein
        Osirus-Kontingent.
      </p>
      <p>
        Ist ein Kontingent aufgebraucht, arbeitest du ab Pro mit deinem eigenen
        Schlüssel sofort weiter, wartest, bis es sich wieder füllt, oder
        wechselst in einen größeren Plan. Es gibt keine Nachzahlung und keine
        Abrechnung nach Verbrauch: Du zahlst nie mehr als den Monatspreis.
      </p>

      <h2>Bezahlung und Kündigung</h2>
      <ul>
        <li>
          Bezahlt wird über <strong>Stripe</strong> (Karte und weitere
          Zahlarten); Osirus sieht und speichert keine Zahlungsdaten.
        </li>
        <li>
          Der Plan wird freigeschaltet, sobald Stripe die Zahlung bestätigt, in
          der Regel in Sekunden.
        </li>
        <li>
          Wechsel, Rechnungen und Kündigung zum Ende des Monats im Kundenportal
          unter Einstellungen, oder ohne Anmeldung über{" "}
          <Link href="/kuendigen">Verträge hier kündigen</Link>.
        </li>
      </ul>

      <h2>Fragen</h2>
      <p>
        Antworten zu Kontingent, Daten und Kündigung stehen in der{" "}
        <Link href={"/hilfe" as Route}>Hilfe</Link>. Für Unternehmen gibt es
        einen{" "}
        <Link href={"/legal/avv" as Route}>Auftragsverarbeitungsvertrag</Link>.
      </p>
    </article>
  );
}
