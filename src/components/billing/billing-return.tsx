"use client";

import type { Route } from "next";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

// Back from Stripe Checkout (/app?billing=success&session_id=… or
// ?billing=cancelled): the plan is unlocked from what Stripe reports for
// that Checkout Session (POST /api/billing/sync), and the person reads the
// outcome in one line. The address bar is cleaned so a reload does not
// repeat it.

const PLAN_LABEL: Record<string, string> = {
  pro: "Pro",
  developer: "Developer",
  ultra_100: "Ultra 100",
  ultra_200: "Ultra 200",
  team: "Team",
  business: "Business",
};

type State =
  | { kind: "checking" }
  | { kind: "active"; plan: string | null }
  | { kind: "pending" }
  | { kind: "cancelled" }
  | { kind: "failed" };

/** Attempts while Stripe still finishes the payment (about 12 seconds). */
const ATTEMPTS = 6;

export function BillingReturn() {
  const params = useSearchParams();
  const router = useRouter();
  // Read once: cleaning the address bar must not end the check.
  const [initial] = useState(() => ({
    billing: params.get("billing"),
    sessionId: params.get("session_id"),
  }));
  const [state, setState] = useState<State | null>(() =>
    initial.billing === "cancelled"
      ? { kind: "cancelled" }
      : initial.billing === "success" && initial.sessionId
        ? { kind: "checking" }
        : null,
  );

  useEffect(() => {
    if (!initial.billing) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("billing");
    url.searchParams.delete("session_id");
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }, [initial.billing]);

  useEffect(() => {
    if (initial.billing !== "success" || !initial.sessionId) return;
    let stopped = false;
    void (async () => {
      for (let attempt = 0; attempt < ATTEMPTS && !stopped; attempt += 1) {
        const response = await fetch("/api/billing/sync", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sessionId: initial.sessionId }),
        }).catch(() => null);
        const body = response?.ok
          ? ((await response.json().catch(() => null)) as {
              state?: string;
              plan?: string | null;
            } | null)
          : null;
        if (stopped) return;
        if (body?.state === "active") {
          setState({ kind: "active", plan: body.plan ?? null });
          // The quota bars and plan pages read the new plan.
          router.refresh();
          return;
        }
        // Refused (not this person's checkout) or not configured: no retry.
        if (response && !response.ok && response.status < 500) {
          setState({ kind: "failed" });
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
      if (!stopped) setState({ kind: "pending" });
    })();
    return () => {
      stopped = true;
    };
  }, [initial.billing, initial.sessionId, router]);

  if (!state) return null;
  const close = () => setState(null);
  return (
    <div
      className={`billing-return billing-return-${state.kind}`}
      role="status"
      aria-live="polite"
    >
      <p>
        {state.kind === "checking" ? (
          "Zahlung erhalten – dein Plan wird freigeschaltet …"
        ) : state.kind === "active" ? (
          <>
            <strong>
              {state.plan
                ? `${PLAN_LABEL[state.plan] ?? state.plan} ist freigeschaltet.`
                : "Dein Abo ist eingerichtet."}
            </strong>{" "}
            Viel Freude mit Osirus.
          </>
        ) : state.kind === "pending" ? (
          "Stripe bestätigt die Zahlung noch. Dein Plan wird freigeschaltet, sobald sie bestätigt ist; du musst nichts weiter tun."
        ) : state.kind === "cancelled" ? (
          "Der Kauf wurde abgebrochen. Es wurde nichts berechnet."
        ) : (
          <>
            Die Freischaltung konnte hier nicht geprüft werden. Dein Plan steht
            unter{" "}
            <Link href={"/app/settings#plan-heading" as Route}>
              Einstellungen
            </Link>
            .
          </>
        )}
      </p>
      {state.kind === "checking" ? null : (
        <button
          type="button"
          className="billing-return-close"
          onClick={close}
          aria-label="Hinweis schließen"
        >
          ×
        </button>
      )}
    </div>
  );
}
