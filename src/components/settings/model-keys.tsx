"use client";

import { Check, ExternalLink, KeyRound, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge } from "../ui/badge";
import { RelativeTime } from "../ui/relative-time";

// Settings → Modelle, owners only: the keys of the model services. A key
// saved here is checked with its service, sealed, and live on every
// instance within a minute; it stands in place of the environment's key.
// It is never shown again, only its last four characters.

export type ModelKeyRow = {
  id: string;
  label: string;
  /** The environment variable that can supply a key too. */
  envVar: string | null;
  saved: { last4: string; savedAt: string; verified: boolean } | null;
  /** A key from the environment is in use. */
  fromEnvironment: boolean;
  /** The service answered with the key in use. */
  ok: boolean;
  /** Chat models the service lists; null for a key that lists none. */
  models: number | null;
};

const ABOUT: Record<string, { hint: string; console?: string }> = {
  unorouter: {
    hint: "Der Hauptdienst: alle Top-Modelle, bezahlt nach Verbrauch.",
    console: "https://unorouter.com/de/billing",
  },
  "unorouter-access": {
    hint: "Liest das Guthaben bei UnoRouter. Damit sperrt Osirus bezahlte Modelle rechtzeitig, bevor das Guthaben leer ist.",
    console: "https://unorouter.com/de/billing",
  },
  openrouter: {
    hint: "Bezahlte Modelle nach Verbrauch und kostenlose Varianten.",
    console: "https://openrouter.ai/settings/keys",
  },
  groq: {
    hint: "Schnelle offene Modelle. Das kostenlose Kontingent hat enge Tageslimits.",
    console: "https://console.groq.com/keys",
  },
  cerebras: {
    hint: "Schnelle offene Modelle. Startguthaben erst nach hinterlegter Zahlungsart.",
    console: "https://cloud.cerebras.ai",
  },
  nvidia: {
    hint: "Offene Modelle. Der kostenlose Zugang ist laut NVIDIA nur zum Ausprobieren gedacht, nicht für den Betrieb mit Kunden.",
    console: "https://build.nvidia.com",
  },
};

/** Shown first; the rest sit behind "Weitere Dienste". */
const MAIN = [
  "unorouter",
  "unorouter-access",
  "openrouter",
  "groq",
  "cerebras",
  "nvidia",
];

type Note = { id: string; text: string; ok: boolean };

export function ModelKeys(props: { rows: ModelKeyRow[] }) {
  const router = useRouter();
  const [rows, setRows] = useState(props.rows);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);

  const save = async (row: ModelKeyRow) => {
    const key = drafts[row.id]?.trim();
    if (!key) return;
    setBusy(row.id);
    setNote(null);
    const failed = "Der Schlüssel konnte nicht gespeichert werden.";
    try {
      const response = await fetch("/api/owner/model-keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ service: row.id, key }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        key?: {
          last4: string;
          savedAt: string;
          verifiedAt: string | null;
          models: number | null;
        };
        message?: string;
      };
      if (!response.ok || !body.key) {
        setNote({ id: row.id, ok: false, text: body.message ?? failed });
        return;
      }
      const saved = body.key;
      setRows((current) =>
        current.map((entry) =>
          entry.id === row.id
            ? {
                ...entry,
                saved: {
                  last4: saved.last4,
                  savedAt: saved.savedAt,
                  verified: Boolean(saved.verifiedAt),
                },
                fromEnvironment: false,
                ok: Boolean(saved.verifiedAt) || entry.ok,
                models: saved.models ?? entry.models,
              }
            : entry,
        ),
      );
      setDrafts((current) => ({ ...current, [row.id]: "" }));
      setNote({
        id: row.id,
        ok: true,
        text: saved.verifiedAt
          ? `Geprüft und gespeichert${
              saved.models === null
                ? ""
                : `: ${saved.models} Modelle erreichbar`
            }. In spätestens einer Minute überall aktiv.`
          : "Gespeichert. Dieser Dienst lässt sich vorab nicht prüfen; der erste Aufruf zeigt, ob der Schlüssel gilt.",
      });
      router.refresh();
    } catch {
      setNote({ id: row.id, ok: false, text: failed });
    } finally {
      setBusy(null);
    }
  };

  const remove = async (row: ModelKeyRow) => {
    setBusy(row.id);
    setNote(null);
    const response = await fetch(`/api/owner/model-keys/${row.id}`, {
      method: "DELETE",
    }).catch(() => null);
    setBusy(null);
    if (!response?.ok) {
      setNote({
        id: row.id,
        ok: false,
        text: "Der Schlüssel konnte nicht entfernt werden.",
      });
      return;
    }
    setRows((current) =>
      current.map((entry) =>
        entry.id === row.id ? { ...entry, saved: null } : entry,
      ),
    );
    setNote({
      id: row.id,
      ok: true,
      text: "Entfernt. Ab jetzt gilt wieder der Schlüssel aus der Umgebung, falls dort einer gesetzt ist.",
    });
    router.refresh();
  };

  const item = (row: ModelKeyRow) => {
    const about = ABOUT[row.id];
    const inUse = Boolean(row.saved) || row.fromEnvironment;
    const message = note?.id === row.id ? note : null;
    return (
      <li key={row.id} className="own-key">
        <div className="own-key-head">
          <div>
            <strong>{row.label}</strong>
            {about ? <span className="own-key-hint">{about.hint}</span> : null}
          </div>
          <span className="model-key-state">
            {!inUse ? (
              <Badge>Kein Schlüssel</Badge>
            ) : row.ok ? (
              <Badge tone="success">
                {row.models === null
                  ? "Verbunden"
                  : `Verbunden · ${row.models} Modelle`}
              </Badge>
            ) : row.saved && !row.saved.verified ? (
              <Badge>Ungeprüft</Badge>
            ) : (
              <Badge tone="warning">Nicht erreichbar</Badge>
            )}
          </span>
        </div>
        <p className="own-key-saved">
          {row.saved ? (
            <>
              <Check size={14} aria-hidden="true" />
              Hier gespeichert · …{row.saved.last4} ·{" "}
              <RelativeTime value={row.saved.savedAt} />
            </>
          ) : row.fromEnvironment && row.envVar ? (
            <>
              Aus der Umgebung · <code>{row.envVar}</code>
            </>
          ) : (
            "Noch kein Schlüssel hinterlegt."
          )}
        </p>
        <form
          className="own-key-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save(row);
          }}
        >
          <input
            className="input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            aria-label={`Schlüssel für ${row.label}`}
            placeholder={
              inUse ? "Neuen Schlüssel eintragen" : "Schlüssel eintragen"
            }
            value={drafts[row.id] ?? ""}
            disabled={busy === row.id}
            onChange={(event) =>
              setDrafts((current) => ({
                ...current,
                [row.id]: event.target.value,
              }))
            }
          />
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={busy === row.id || !(drafts[row.id] ?? "").trim()}
          >
            <KeyRound size={14} aria-hidden="true" />
            {busy === row.id ? "Prüft…" : "Prüfen und speichern"}
          </button>
          {row.saved ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void remove(row)}
              disabled={busy === row.id}
              aria-label={`Schlüssel für ${row.label} entfernen`}
            >
              <Trash2 size={14} aria-hidden="true" />
              Entfernen
            </button>
          ) : null}
          {about?.console ? (
            <a
              className="btn btn-ghost btn-sm"
              href={about.console}
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink size={14} aria-hidden="true" />
              Schlüssel holen
            </a>
          ) : null}
        </form>
        {message ? (
          <p
            className={message.ok ? "own-key-ok" : "composer-error"}
            role={message.ok ? "status" : "alert"}
          >
            {message.text}
          </p>
        ) : null}
      </li>
    );
  };

  const main = MAIN.flatMap((id) => rows.filter((row) => row.id === id));
  const more = rows.filter((row) => !MAIN.includes(row.id));

  return (
    <div className="own-keys">
      <ul className="own-key-list">{main.map(item)}</ul>
      {more.length ? (
        <details
          className="model-keys-more"
          open={more.some((row) => row.saved || row.fromEnvironment)}
        >
          <summary>Weitere Dienste ({more.length})</summary>
          <ul className="own-key-list">{more.map(item)}</ul>
        </details>
      ) : null}
    </div>
  );
}
