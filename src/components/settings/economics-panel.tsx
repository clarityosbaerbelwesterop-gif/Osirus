import { ProviderReceipt } from "./provider-receipt";
import { LOW_CREDIT_DAYS, type Economics } from "@/lib/billing/economics";
import { MIN_FUNDED_USD } from "@/lib/gateway/provider-credit";
import { Badge } from "../ui/badge";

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
    <div className="table-wrap owner-budgets">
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
              {eur(data.revenueEur)} brutto, {eur(data.netEur)} nach geschätzten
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
            <th scope="row">Bei Osirus ({100 - share} %)</th>
            <td>
              {eur(data.marginEur)} pro Monat vor Betriebskosten, Wechselkursen
              und Erstattungen
            </td>
          </tr>
          {data.unoRouterOnly ? null : (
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
                    Nicht abrufbar. OpenRouter nennt den Kontostand nur mit
                    einem Management Key: als Secret OPENROUTER_MANAGEMENT_KEY
                    hinterlegen.
                  </>
                )}
              </td>
            </tr>
          )}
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
          {data.unoRouterOnly ? null : (
            <tr>
              <th scope="row">OpenRouter-Kosten</th>
              <td>
                {usd(data.spentWeekUsd)} in 7 Tagen, {usd(data.spentMonthUsd)}{" "}
                in 30 Tagen
              </td>
            </tr>
          )}
          <tr>
            <th scope="row">Cache (30 Tage)</th>
            <td>
              {data.savings.cachedAnswers.toLocaleString("de-DE")} Antworten
              ohne Modellaufruf (≈ {usd(data.savings.answersUsd)} gespart),
              Prompt-Cache ≈ {usd(data.savings.promptUsd)} gespart
            </td>
          </tr>
          <tr>
            <th scope="row">Modellbudget aus Zahlungen (30 Tage)</th>
            <td>
              {data.funding ? (
                <>
                  {eur(data.funding.shareCents / 100)} reserviert. Davon{" "}
                  {eur(data.funding.transferredCents / 100)} zu Stripe Issuing
                  umgebucht.
                  {data.funding.failedCents > 0 ? (
                    <>
                      {" "}
                      Für {eur(data.funding.failedCents / 100)} fehlt die
                      Bestätigung von Stripe.
                    </>
                  ) : null}
                </>
              ) : (
                "Zurzeit nicht abrufbar"
              )}
            </td>
          </tr>
          {data.funding &&
            (data.unoRouterOnly
              ? (["unorouter"] as const)
              : (["unorouter", "openrouter"] as const)
            ).map((provider) => {
              const budget = data.funding!.providers[provider];
              const uno = provider === "unorouter";
              return (
                <tr key={provider}>
                  <th scope="row">
                    {uno ? "UnoRouter" : "OpenRouter"} seit Umstellung
                  </th>
                  <td>
                    <strong>{eur(budget.open / 100)} offen</strong> ·{" "}
                    {eur(budget.allocated / 100)} reserviert ·{" "}
                    {eur(budget.confirmed / 100)} durch Belege erfasst
                    <p>
                      <a
                        href={
                          uno
                            ? "https://unorouter.com/de/billing"
                            : "https://openrouter.ai/settings/credits"
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Abrechnung bei {uno ? "UnoRouter" : "OpenRouter"} öffnen
                      </a>
                    </p>
                    <ProviderReceipt provider={provider} open={budget.open} />
                  </td>
                </tr>
              );
            })}
        </tbody>
      </table>
    </div>
  );
}
