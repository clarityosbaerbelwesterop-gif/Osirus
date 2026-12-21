import { settleProviderFunding } from "@/app/app/actions";
import { LOW_CREDIT_DAYS, type Economics } from "@/lib/billing/economics";
import { providerSplit } from "@/lib/billing/provider-funding-split";
import { MIN_FUNDED_USD } from "@/lib/gateway/provider-credit";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const eur = (value: number) =>
  value.toLocaleString("de-DE", { style: "currency", currency: "EUR" });
const usd = (value: number) =>
  `${value.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;

/** Owner view: subscriptions → model budget → OpenRouter and UnoRouter credit, and what the caches saved. */
export function EconomicsPanel({
  data,
  modelShare,
}: {
  data: Economics | null;
  modelShare: number;
}) {
  if (!data)
    return <p className="subtle">Die Zahlen sind gerade nicht abrufbar.</p>;
  const share = Math.round(modelShare * 100);
  const subscribed = data.plans.filter((plan) => plan.count > 0);
  const days = data.daysLeft === null ? null : Math.floor(data.daysLeft);
  const uno = data.uno;
  const unoDays = uno?.daysLeft == null ? null : Math.floor(uno.daysLeft);
  return (
    <div className="table-wrap">
      <table className="table">
        <tbody>
          <tr>
            <th scope="row">Aktive Abos</th>
            <td>
              {subscribed.length
                ? subscribed
                    .map((plan) => `${plan.count} × ${plan.label}`)
                    .join(", ")
                : "Noch keine"}
            </td>
          </tr>
          <tr>
            <th scope="row">Umsatz pro Monat</th>
            <td>
              {eur(data.revenueEur)} brutto, {eur(data.netEur)} nach
              Stripe-Gebühren
            </td>
          </tr>
          <tr>
            <th scope="row">Modellbudget ({share} %)</th>
            <td>
              {eur(data.modelBudgetEur)} ≈ {usd(data.modelBudgetUsd)} pro Monat
            </td>
          </tr>
          <tr>
            <th scope="row">Marge ({100 - share} %)</th>
            <td>{eur(data.marginEur)} pro Monat, auch bei voller Nutzung</td>
          </tr>
          <tr>
            <th scope="row">OpenRouter-Guthaben</th>
            <td>
              {data.credit ? (
                <>
                  {usd(data.credit.remainingUsd)}{" "}
                  {data.credit.remainingUsd <= MIN_FUNDED_USD ? (
                    <Badge tone="danger">Aufgebraucht</Badge>
                  ) : days !== null && days < LOW_CREDIT_DAYS ? (
                    <Badge tone="warning">Reicht noch {days} Tage</Badge>
                  ) : (
                    <Badge tone="success">
                      {days === null ? "Gedeckt" : `Reicht ${days} Tage`}
                    </Badge>
                  )}
                </>
              ) : (
                <>
                  Nicht abrufbar. OpenRouter nennt den Kontostand nur mit einem
                  Management Key: als Secret OPENROUTER_MANAGEMENT_KEY
                  hinterlegen.
                </>
              )}
            </td>
          </tr>
          <tr>
            <th scope="row">UnoRouter-Guthaben</th>
            <td>
              {uno?.credit ? (
                <>
                  {usd(uno.credit.remainingUsd)}{" "}
                  {uno.credit.remainingUsd <= MIN_FUNDED_USD ? (
                    <Badge tone="danger">Aufgebraucht</Badge>
                  ) : unoDays !== null && unoDays < LOW_CREDIT_DAYS ? (
                    <Badge tone="warning">Reicht noch {unoDays} Tage</Badge>
                  ) : (
                    <Badge tone="success">
                      {unoDays === null ? "Gedeckt" : `Reicht ${unoDays} Tage`}
                    </Badge>
                  )}{" "}
                  · {usd(uno.spentWeekUsd)} in 7 Tagen.{" "}
                  {uno.advice.plan
                    ? `Abo ${uno.advice.plan} lohnt sich: ${usd(uno.advice.monthlyUsd)} im Monat ergeben doppeltes Guthaben.`
                    : "Unter 10 $ pro Woche: nach Bedarf aufladen, das Guthaben verfällt nicht."}
                </>
              ) : (
                <>
                  Nicht abrufbar. Den Kontostand liest nur der Access Token
                  (UnoRouter → Settings → Security → API access): als Secret
                  UNOROUTER_ACCESS_TOKEN hinterlegen.
                </>
              )}
            </td>
          </tr>
          <tr>
            <th scope="row">Modellkosten</th>
            <td>
              {usd(data.spentWeekUsd)} in 7 Tagen, {usd(data.spentMonthUsd)} in
              30 Tagen
            </td>
          </tr>
          <tr>
            <th scope="row">Cache (30 Tage)</th>
            <td>
              {data.savings.cachedAnswers.toLocaleString("de-DE")} Antworten
              ohne Modellaufruf (≈ {usd(data.savings.answersUsd)} gespart),
              Prompt-Cache ≈ {usd(data.savings.promptUsd)} gespart
            </td>
          </tr>
          <tr>
            <th scope="row">Weitergabe an Anbieter</th>
            <td>
              {data.funding ? (
                <FundingCell funding={data.funding} data={data} />
              ) : (
                "Noch keine Zahlungen erfasst"
              )}
            </td>
          </tr>
          <tr>
            <th scope="row">Automatische Aufladung</th>
            <td>
              Bei OpenRouter unter Credits: unter {usd(data.topUp.belowUsd)} um{" "}
              {usd(data.topUp.amountUsd)} aufladen
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/**
 * The models' share of what customers paid, and what is still to be passed
 * on: split by where the models ran this week, with the top-up pages and a
 * way to close it once topped up by hand.
 */
function FundingCell({
  funding,
  data,
}: {
  funding: NonNullable<Economics["funding"]>;
  data: Economics;
}) {
  const split = providerSplit(funding.openCents, {
    openrouter: data.spentWeekUsd,
    unorouter: data.uno?.spentWeekUsd ?? 0,
  });
  return (
    <>
      {eur(funding.shareCents / 100)} Modellanteil aus Zahlungen der letzten 30
      Tage, davon {eur(funding.transferredCents / 100)} übertragen.{" "}
      {funding.mode === "stripe_issuing" ? (
        <Badge tone="success">Automatisch</Badge>
      ) : (
        <Badge>Von Hand</Badge>
      )}
      {funding.openCents > 0 ? (
        <form action={settleProviderFunding} className="funding-open">
          <p>
            Offen: {eur(funding.openCents / 100)}. Vorschlag nach dem Verbrauch
            der letzten 7 Tage: OpenRouter {eur(split.openrouterCents / 100)},
            UnoRouter {eur(split.unorouterCents / 100)}.
          </p>
          <p>
            <a
              href="https://openrouter.ai/settings/credits"
              target="_blank"
              rel="noreferrer"
            >
              OpenRouter aufladen
            </a>{" "}
            ·{" "}
            <a href="https://unorouter.com" target="_blank" rel="noreferrer">
              UnoRouter aufladen
            </a>
          </p>
          <Button type="submit" size="sm">
            Als aufgeladen markieren
          </Button>
        </form>
      ) : null}
    </>
  );
}
