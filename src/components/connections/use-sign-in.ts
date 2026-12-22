"use client";

import { useEffect, useState } from "react";
import { send } from "./send";

const AGAIN = "Versuch es noch einmal.";

const TEXTS: Record<string, string> = {
  denied: "Du hast die Anmeldung abgebrochen. Es wurde nichts verbunden.",
  invalid_grant: `Diese Anmeldung gilt nicht mehr. ${AGAIN}`,
  unreachable: "Der Dienst antwortet gerade nicht. Versuch es später erneut.",
  not_offered:
    "Dieser Server bietet keine Anmeldung an. Verbinde ihn mit einem Token.",
  unsupported:
    "Die Anmeldung dieses Dienstes ist nicht sicher genug. Osirus verbindet ihn nicht.",
  issuer_mismatch:
    "Die Antwort kam nicht von dem Dienst, bei dem du dich angemeldet hast. Es wurde nichts verbunden.",
  client_required: "Dieser Dienst ist bei uns noch nicht freigeschaltet.",
  rate_limited: "Zu viele Versuche. Warte eine Minute und versuch es erneut.",
  connector_key_not_configured:
    "Verbindungen sind in dieser Installation noch nicht eingerichtet.",
  invalid_request: "Gib einen Namen und eine https://-URL ein.",
  not_https: "Die URL muss mit https:// beginnen.",
};

/** What to tell the person about a sign-in that led nowhere. */
export const signInError = (code: string | undefined) =>
  (code && Object.hasOwn(TEXTS, code) && TEXTS[code]) ||
  `Die Anmeldung hat nicht geklappt. ${AGAIN}`;

type Target =
  { tile: string } | { serverId: string } | { name: string; url: string };

/** Leaves for a service's sign-in page; `leaving` is what was tapped. */
export function useSignIn() {
  const [leaving, setLeaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Back from the service with the browser's own button: the page returns
  // as it was left, still waiting.
  useEffect(() => {
    const returned = (event: PageTransitionEvent) => {
      if (event.persisted) setLeaving(null);
    };
    window.addEventListener("pageshow", returned);
    return () => window.removeEventListener("pageshow", returned);
  }, []);

  const signIn = async (key: string, target: Target) => {
    setLeaving(key);
    setError(null);
    const result = await send("/api/mcp/oauth/start", "POST", target);
    if (result.ok && result.url) return window.location.assign(result.url);
    setLeaving(null);
    setError(signInError(result.error));
  };
  return { leaving, error, signIn };
}
