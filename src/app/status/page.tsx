import type { Metadata, Route } from "next";
import Link from "next/link";
import { authConfigured } from "@/lib/auth/server";
import { db } from "@/lib/db/client";
import { env } from "@/lib/env";

// The public status page: what works right now, checked when the page is
// served (at most once a minute per instance). Nothing here names a
// provider, a key or an internal address.

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Status",
  description:
    "Betriebszustand von Osirus: Anwendung, Anmeldung, Datenbank, Sprachmodelle und Bot-Computer, live geprüft.",
  alternates: { canonical: "/status" },
};

type Check = { label: string; detail: string; ok: boolean | null };

const TTL_MS = 60_000;
let cached: { at: number; checks: Promise<Check[]> } | null = null;

async function within<T>(ms: number, work: Promise<T>, fallback: T) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function runChecks(): Promise<Check[]> {
  const database = env.DATABASE_URL
    ? await within(
        4_000,
        db()
          .query("select 1 as ok")
          .then(() => true)
          .catch(() => false),
        false,
      )
    : null;
  const models = await within(
    6_000,
    import("@/lib/gateway/models")
      .then(({ listGatewayModels }) => listGatewayModels())
      .then((listing) => listing.models.length)
      .catch(() => 0),
    0,
  );
  const sandbox = await within(
    4_000,
    import("@/lib/sandbox")
      .then(({ sandboxAvailability }) => sandboxAvailability())
      .then((availability) => availability.configured)
      .catch(() => false),
    false,
  );
  return [
    { label: "Anwendung", detail: "Website und Arbeitsbereich", ok: true },
    {
      label: "Anmeldung",
      detail: "Konto, E-Mail und GitHub",
      ok: authConfigured,
    },
    {
      label: "Datenbank",
      detail: "Speicherung in Frankfurt",
      ok: database,
    },
    {
      label: "Sprachmodelle",
      detail: models
        ? `${models} Modelle erreichbar`
        : "Keine Modellliste erreichbar",
      ok: models > 0,
    },
    {
      label: "Bot-Computer und Code",
      detail: "Abgeschottete Sandboxen in Frankfurt",
      ok: sandbox,
    },
  ];
}

function checks() {
  const now = Date.now();
  if (!cached || now - cached.at > TTL_MS)
    cached = { at: now, checks: runChecks() };
  return cached.checks;
}

const STATE = {
  ok: { text: "In Betrieb", className: "status-ok" },
  down: { text: "Gestört", className: "status-down" },
  unknown: { text: "Nicht geprüft", className: "status-unknown" },
};

export default async function StatusPage() {
  const list = await checks();
  const allOk = list.every((check) => check.ok !== false);
  const checkedAt = new Date().toLocaleString("de-DE", {
    timeZone: "Europe/Berlin",
    dateStyle: "medium",
    timeStyle: "short",
  });
  return (
    <article className="legal-body status" lang="de">
      <h1>Status</h1>
      <p
        className={`status-summary ${allOk ? "status-ok" : "status-down"}`}
        role="status"
      >
        {allOk
          ? "Alle Systeme in Betrieb."
          : "Ein Teil von Osirus ist gerade gestört. Wir arbeiten daran."}
      </p>
      <ul className="status-list">
        {list.map((check) => {
          const state =
            check.ok === null
              ? STATE.unknown
              : check.ok
                ? STATE.ok
                : STATE.down;
          return (
            <li key={check.label}>
              <span>
                <strong>{check.label}</strong>
                <span className="subtle"> {check.detail}</span>
              </span>
              <span className={`status-badge ${state.className}`}>
                {state.text}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="subtle">
        Geprüft am {checkedAt} (Ortszeit Berlin), höchstens einmal pro Minute.
        Täglich prüft zusätzlich ein vollständiger Testdurchlauf Anmeldung,
        Chat, Bots, Zahlungsseite und Löschung gegen die Produktion.
      </p>
      <p>
        Probleme bemerkt? <Link href={"/hilfe" as Route}>Hilfe</Link> oder
        direkt an die Adresse im <Link href="/legal/impressum">Impressum</Link>.
      </p>
    </article>
  );
}
