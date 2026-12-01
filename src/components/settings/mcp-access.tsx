"use client";

import { Check, Copy, KeyRound, Trash2 } from "lucide-react";
import { useState } from "react";
import { RelativeTime } from "../ui/relative-time";

// Settings → KI-Tools (MCP): personal access tokens for Osirus as an MCP
// server, and the lines that connect Claude Code or Cursor. A new token is
// shown once; Osirus keeps only its hash.

export type AccessTokenView = {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
};

function CopyBlock({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mcp-snippet">
      <div className="mcp-snippet-head">
        <span>{label}</span>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() =>
            void navigator.clipboard
              ?.writeText(text)
              .then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1600);
              })
              .catch(() => undefined)
          }
        >
          {copied ? (
            <Check size={14} aria-hidden="true" />
          ) : (
            <Copy size={14} aria-hidden="true" />
          )}
          {copied ? "Kopiert" : "Kopieren"}
        </button>
      </div>
      <pre>
        <code>{text}</code>
      </pre>
    </div>
  );
}

export function McpAccess(props: {
  tokens: AccessTokenView[];
  endpoint: string;
}) {
  const [tokens, setTokens] = useState(props.tokens);
  const [name, setName] = useState("Claude Code");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/account/access-tokens", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        token?: AccessTokenView & { token: string };
        message?: string;
      };
      if (!response.ok || !body.token) {
        setError(body.message ?? "Das Token konnte nicht erstellt werden.");
        return;
      }
      const { token, ...view } = body.token;
      setFresh(token);
      setTokens((current) => [view, ...current]);
    } catch {
      setError("Das Token konnte nicht erstellt werden.");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    setError(null);
    const response = await fetch(`/api/account/access-tokens/${id}`, {
      method: "DELETE",
    }).catch(() => null);
    if (!response?.ok) {
      setError("Das Token konnte nicht widerrufen werden.");
      return;
    }
    setTokens((current) => current.filter((token) => token.id !== id));
  };

  const shown = fresh ?? "osk_…";
  return (
    <div className="mcp-access">
      <form
        className="mcp-create"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <label>
          Name des Zugangs
          <input
            className="input"
            value={name}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
            required
          />
        </label>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={busy || !name.trim()}
        >
          <KeyRound size={16} aria-hidden="true" />
          {busy ? "Erstellt…" : "Token erstellen"}
        </button>
      </form>
      {error ? (
        <p className="composer-error" role="alert">
          {error}
        </p>
      ) : null}

      {fresh ? (
        <div className="mcp-fresh" role="status">
          <p>
            <strong>Dein neues Token</strong>, nur jetzt sichtbar. Osirus
            speichert es nicht im Klartext; geht es verloren, erstelle ein
            neues.
          </p>
          <CopyBlock label="Token" text={fresh} />
        </div>
      ) : null}

      <CopyBlock
        label="Claude Code"
        text={`claude mcp add --transport http osirus ${props.endpoint} --header "Authorization: Bearer ${shown}"`}
      />
      <CopyBlock
        label="Cursor (~/.cursor/mcp.json)"
        text={JSON.stringify(
          {
            mcpServers: {
              osirus: {
                url: props.endpoint,
                headers: { Authorization: `Bearer ${shown}` },
              },
            },
          },
          null,
          2,
        )}
      />

      <h3 className="mcp-list-title">Aktive Zugänge</h3>
      {tokens.length ? (
        <ul className="mcp-tokens">
          {tokens.map((token) => (
            <li key={token.id}>
              <div>
                <strong>{token.name}</strong>
                <span className="mcp-token-meta">
                  {token.prefix}… · erstellt{" "}
                  <RelativeTime value={token.createdAt} />
                  {token.lastUsedAt ? (
                    <>
                      {" "}
                      · zuletzt genutzt{" "}
                      <RelativeTime value={token.lastUsedAt} />
                    </>
                  ) : (
                    " · noch nie genutzt"
                  )}
                </span>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void revoke(token.id)}
                aria-label={`${token.name} widerrufen`}
              >
                <Trash2 size={14} aria-hidden="true" />
                Widerrufen
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mcp-empty">Noch kein Zugang erstellt.</p>
      )}
    </div>
  );
}
