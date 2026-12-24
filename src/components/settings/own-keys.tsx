"use client";

import { Check, ExternalLink, KeyRound, Trash2 } from "lucide-react";
import { useState } from "react";
import { RelativeTime } from "../ui/relative-time";

// Settings → Eigene Schlüssel (bring your own key). A key is checked with
// its provider before Osirus keeps it, sealed; it is never shown again,
// only its last four characters.

export type OwnKeyView = {
  provider: string;
  label: string;
  last4: string;
  createdAt: string;
  verifiedAt: string | null;
  lastUsedAt: string | null;
};

const PROVIDERS: Array<{
  id: string;
  label: string;
  hint: string;
  /** Where the person creates a key. */
  console: string;
}> = [
  {
    id: "own-openrouter",
    label: "OpenRouter",
    hint: "Ein Schlüssel für Claude, GPT, Gemini, Grok und viele mehr.",
    console: "https://openrouter.ai/settings/keys",
  },
  {
    id: "own-anthropic",
    label: "Anthropic",
    hint: "Claude-Modelle.",
    console: "https://console.anthropic.com/settings/keys",
  },
  {
    id: "own-openai",
    label: "OpenAI",
    hint: "GPT-Modelle.",
    console: "https://platform.openai.com/api-keys",
  },
  {
    id: "own-xai",
    label: "xAI",
    hint: "Grok-Modelle.",
    console: "https://console.x.ai",
  },
  {
    id: "own-google",
    label: "Google",
    hint: "Gemini-Modelle.",
    console: "https://aistudio.google.com/apikey",
  },
];

export function OwnKeys(props: { keys: OwnKeyView[]; allowed: boolean }) {
  const [keys, setKeys] = useState(props.keys);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{
    provider: string;
    text: string;
    ok: boolean;
  } | null>(null);

  const save = async (provider: string) => {
    const key = drafts[provider]?.trim();
    if (!key) return;
    setBusy(provider);
    setMessage(null);
    try {
      const response = await fetch("/api/account/provider-keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider, key }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        key?: OwnKeyView & { models: number };
        message?: string;
      };
      if (!response.ok || !body.key) {
        setMessage({
          provider,
          ok: false,
          text:
            body.message ?? "Der Schlüssel konnte nicht gespeichert werden.",
        });
        return;
      }
      const { models, ...view } = body.key;
      setKeys((current) => [
        ...current.filter((entry) => entry.provider !== provider),
        view,
      ]);
      setDrafts((current) => ({ ...current, [provider]: "" }));
      setMessage({
        provider,
        ok: true,
        text: `Geprüft und gespeichert: ${models} Modelle erreichbar.`,
      });
    } catch {
      setMessage({
        provider,
        ok: false,
        text: "Der Schlüssel konnte nicht gespeichert werden.",
      });
    } finally {
      setBusy(null);
    }
  };

  const remove = async (provider: string) => {
    setBusy(provider);
    setMessage(null);
    const response = await fetch(`/api/account/provider-keys/${provider}`, {
      method: "DELETE",
    }).catch(() => null);
    setBusy(null);
    if (!response?.ok) {
      setMessage({
        provider,
        ok: false,
        text: "Der Schlüssel konnte nicht gelöscht werden.",
      });
      return;
    }
    setKeys((current) =>
      current.filter((entry) => entry.provider !== provider),
    );
  };

  return (
    <div className="own-keys">
      {!props.allowed ? (
        <p className="composer-banner" role="status">
          Eigene Schlüssel gibt es ab Pro, auch in der kostenlosen Testwoche.
        </p>
      ) : null}
      <ul className="own-key-list">
        {PROVIDERS.map((provider) => {
          const saved = keys.find((entry) => entry.provider === provider.id);
          const note = message?.provider === provider.id ? message : null;
          return (
            <li key={provider.id} className="own-key">
              <div className="own-key-head">
                <div>
                  <strong>{provider.label}</strong>
                  <span className="own-key-hint">{provider.hint}</span>
                  <a
                    className="own-key-link"
                    href={provider.console}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Schlüssel holen
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                </div>
                {saved ? (
                  <span className="own-key-saved">
                    <Check size={14} aria-hidden="true" />…{saved.last4}
                    {saved.lastUsedAt ? (
                      <>
                        {" "}
                        · zuletzt genutzt{" "}
                        <RelativeTime value={saved.lastUsedAt} />
                      </>
                    ) : (
                      " · noch nicht genutzt"
                    )}
                  </span>
                ) : null}
              </div>
              <form
                className="own-key-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void save(provider.id);
                }}
              >
                <input
                  className="input"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={`${provider.label}-Schlüssel`}
                  placeholder={
                    saved ? "Neuen Schlüssel eintragen" : "Schlüssel eintragen"
                  }
                  value={drafts[provider.id] ?? ""}
                  disabled={!props.allowed || busy === provider.id}
                  onChange={(event) =>
                    setDrafts((current) => ({
                      ...current,
                      [provider.id]: event.target.value,
                    }))
                  }
                />
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={
                    !props.allowed ||
                    busy === provider.id ||
                    !(drafts[provider.id] ?? "").trim()
                  }
                >
                  <KeyRound size={14} aria-hidden="true" />
                  {busy === provider.id ? "Prüft…" : "Prüfen und speichern"}
                </button>
                {saved ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => void remove(provider.id)}
                    disabled={busy === provider.id}
                    aria-label={`${provider.label}-Schlüssel löschen`}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    Löschen
                  </button>
                ) : null}
              </form>
              {note ? (
                <p
                  className={note.ok ? "own-key-ok" : "composer-error"}
                  role={note.ok ? "status" : "alert"}
                >
                  {note.text}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
