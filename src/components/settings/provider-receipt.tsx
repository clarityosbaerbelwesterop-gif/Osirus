"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { FundingProvider } from "@/lib/billing/provider-funding";

export function ProviderReceipt({
  provider,
  open,
}: {
  provider: FundingProvider;
  open: number;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const name = provider === "unorouter" ? "UnoRouter" : "OpenRouter";
  return (
    <details>
      <summary>Beleg für {name} erfassen</summary>
      <form
        className="stack"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          const form = event.currentTarget;
          const data = new FormData(form);
          const amountCents = Math.round(
            Number(String(data.get("amount")).replace(",", ".")) * 100,
          );
          if (
            !Number.isSafeInteger(amountCents) ||
            amountCents < 1 ||
            amountCents > open
          ) {
            setNotice("Der Betrag muss ins offene Budget passen.");
            return;
          }
          setBusy(true);
          setNotice("");
          const response = await fetch("/api/billing/provider-receipts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              provider,
              receipt: data.get("receipt"),
              amountCents,
            }),
          }).catch(() => null);
          setBusy(false);
          if (response?.ok) {
            form.reset();
            setNotice("Beleg erfasst.");
            router.refresh();
          } else if (response?.status === 409) {
            setNotice(
              "Der Beleg ist schon erfasst oder das Budget reicht nicht mehr.",
            );
            router.refresh();
          } else
            setNotice(
              "Speichern fehlgeschlagen. Prüfe deine Angaben und versuch es erneut.",
            );
        }}
      >
        <p>
          Trage nur abgeschlossene Aufladungen ein. Hier löst du keine Zahlung
          aus.
        </p>
        <label className="field">
          Belegnummer
          <input
            className="input"
            name="receipt"
            required
            maxLength={100}
            pattern={String.raw`[A-Za-z0-9._\/\-]+`}
          />
        </label>
        <label className="field">
          Abbuchung in Euro inklusive Gebühren
          <input
            className="input"
            name="amount"
            required
            inputMode="decimal"
            pattern="[0-9]+([.,][0-9]{1,2})?"
          />
        </label>
        <button
          className="btn btn-secondary"
          type="submit"
          disabled={busy || open <= 0}
        >
          {busy ? "Speichern …" : "Beleg speichern"}
        </button>
        <span role="status">{notice}</span>
      </form>
    </details>
  );
}
