"use client";

import { ShieldAlert } from "lucide-react";
import { useState } from "react";
import { Field } from "../ui/field";
import { send } from "./send";
import { useSignIn } from "./use-sign-in";

const ADD_ERRORS: Record<string, string> = {
  invalid_request: "Gib einen Namen und eine https://-URL ein.",
  duplicate_name: "Ein Server mit diesem Namen existiert bereits.",
  not_https: "Die URL muss mit https:// beginnen.",
  private_host: "Osirus kann keine lokalen oder internen Hosts erreichen.",
  private_address: "Osirus kann keine privaten Netzwerkadressen erreichen.",
  credentials_in_url: "Zugangsdaten gehören ins Token-Feld, nicht in die URL.",
  invalid_url: "Das ist keine gültige URL.",
  port_not_allowed: "Dieser Port ist nicht erlaubt.",
  connector_key_not_configured:
    "Verbindungen sind in dieser Installation noch nicht eingerichtet.",
};

type RegistryResult = {
  name: string;
  title: string | null;
  description: string;
  remoteUrl: string | null;
  localOnly: boolean;
};

/**
 * Well-known remote MCP servers. One click fills the form; "Add and test"
 * still checks the server and lists its tools for review.
 */
const QUICK_START = [
  {
    name: "GitHub",
    url: "https://api.githubcopilot.com/mcp/",
    token: "GitHub Personal Access Token",
  },
  {
    name: "Neon",
    url: "https://mcp.neon.tech/mcp",
    token: "Neon API Key",
  },
  {
    name: "Cloudflare Docs",
    url: "https://docs.mcp.cloudflare.com/mcp",
    token: null,
  },
  {
    name: "Context7 (Docs)",
    url: "https://mcp.context7.com/mcp",
    token: null,
  },
  {
    name: "DeepWiki",
    url: "https://mcp.deepwiki.com/mcp",
    token: null,
  },
  // Official vendor endpoints as listed in the MCP Registry
  // (com.stripe/mcp, co.huggingface/hf-mcp-server, com.supabase/mcp,
  // app.linear/linear, ai.exa/exa). Services to sign in to are the tiles.
  {
    name: "Stripe",
    url: "https://mcp.stripe.com",
    token: "Stripe Restricted Key (rk_…)",
  },
  {
    name: "Hugging Face",
    url: "https://huggingface.co/mcp",
    token: "Hugging Face Token (hf_…), optional",
  },
  {
    name: "Supabase",
    url: "https://mcp.supabase.com/mcp",
    token: "Supabase Personal Access Token",
  },
  {
    name: "Linear",
    url: "https://mcp.linear.app/mcp",
    token: "Linear API Key",
  },
  {
    name: "Exa (Websuche)",
    url: "https://mcp.exa.ai/mcp",
    token: null,
  },
] as const;

export function AddServerForm({
  onDone,
  onCancel,
}: {
  onDone: () => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<RegistryResult[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [tokenHint, setTokenHint] = useState<string | null>(null);
  const { leaving, error: signInFailed, signIn } = useSignIn();

  const search = async () => {
    setSearching(true);
    setSearchError(null);
    const response = await fetch(
      `/api/mcp/registry?q=${encodeURIComponent(query.trim())}`,
    ).catch(() => null);
    setSearching(false);
    const body = (await response?.json().catch(() => ({}))) as {
      servers?: RegistryResult[];
    };
    if (!response?.ok || !body.servers) {
      setSearchError("Die MCP Registry konnte gerade nicht durchsucht werden.");
      return;
    }
    setResults(body.servers);
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    const result = await send("/api/mcp/servers", "POST", {
      name: name.trim(),
      url: url.trim(),
      token: token.trim() || null,
    });
    setBusy(false);
    // The token leaves the page once it is stored; after a refused add
    // (a typo in the URL) it stays, so the person corrects one field
    // instead of pasting the secret again.
    if (result.ok) {
      setToken("");
      return onDone();
    }
    setError(
      ADD_ERRORS[result.error ?? ""] ??
        "Der Server konnte nicht hinzugefügt werden.",
    );
  };

  return (
    <form
      className="conn-form card card-pad"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="notice notice-warning">
        <ShieldAlert size={16} aria-hidden="true" />
        <span>
          Ein MCP-Server kann Werkzeuge anbieten, die außerhalb von Osirus
          wirken. Füge nur Server hinzu, denen du vertraust. Osirus fragt dich
          vor jedem Aufruf, egal was der Server über sich sagt. Ausgenommen ist
          nur, was du selbst als „liest“ einstellst.
        </span>
      </div>
      <div className="stack">
        <div>
          <p className="field-label">Schnellstart</p>
          <div className="row row-wrap" aria-label="Bekannte MCP-Server">
            {QUICK_START.map((server) => (
              <button
                key={server.name}
                type="button"
                className="btn btn-sm btn-secondary"
                onClick={() => {
                  setName(server.name);
                  setUrl(server.url);
                  setTokenHint(server.token);
                }}
              >
                {server.name}
              </button>
            ))}
          </div>
          <p className="subtle">
            Vercel und Supabase verbindest du unten per Token, GitHub für Code
            über die GitHub-Verbindung.
          </p>
        </div>
        <div className="row row-wrap">
          <Field
            label="In der MCP Registry suchen"
            hint="Die offizielle Registry. Hier lassen sich nur Server mit Remote-Endpunkt hinzufügen."
          >
            {(props) => (
              <input
                {...props}
                className="input"
                type="search"
                value={query}
                placeholder="github, sentry, context7…"
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    if (query.trim().length >= 2) void search();
                  }
                }}
              />
            )}
          </Field>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={searching || query.trim().length < 2}
            onClick={() => void search()}
          >
            {searching ? "Sucht…" : "Suchen"}
          </button>
        </div>
        {searchError ? <p className="field-error">{searchError}</p> : null}
        {results ? (
          results.length ? (
            <ul className="tool-list" aria-label="Ergebnisse aus der Registry">
              {results.map((server) => (
                <li key={server.name} className="tool-item">
                  <div className="tool-main">
                    <p className="tool-name mono">
                      {server.title ?? server.name}
                    </p>
                    <p className="tool-desc">
                      <span>{server.description || "Keine Beschreibung."}</span>
                    </p>
                    <p className="subtle wrap-anywhere">
                      {server.remoteUrl ??
                        (server.localOnly
                          ? "Läuft nur lokal (stdio); kann hier nicht hinzugefügt werden."
                          : "Kein Remote-Endpunkt veröffentlicht.")}
                    </p>
                  </div>
                  {server.remoteUrl ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-secondary"
                      onClick={() => {
                        setName((server.title ?? server.name).slice(0, 80));
                        setUrl(server.remoteUrl!);
                      }}
                    >
                      Übernehmen
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="subtle">Nichts in der Registry passt.</p>
          )
        ) : null}
      </div>
      <Field label="Name" hint="So erscheint dieser Server in Freigaben.">
        {(props) => (
          <input
            {...props}
            className="input"
            value={name}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
          />
        )}
      </Field>
      <Field label="Server-URL" hint="Streamable-HTTP-Endpunkt, nur https.">
        {(props) => (
          <input
            {...props}
            className="input mono"
            type="url"
            inputMode="url"
            placeholder="https://example.com/mcp"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
        )}
      </Field>
      <Field
        label={tokenHint ? `${tokenHint}` : "Bearer-Token (optional)"}
        hint="Wird verschlüsselt gespeichert. Nie wieder angezeigt und nie an das Modell gegeben."
        error={error ?? signInFailed}
      >
        {(props) => (
          <input
            {...props}
            className="input mono"
            type="password"
            autoComplete="off"
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
        )}
      </Field>
      <p className="subtle">
        Bietet der Server eine Anmeldung an, brauchst du kein Token. Die
        Verbindung gehört dann dir allein und steht oben bei den Diensten.
      </p>
      <div className="row row-wrap">
        <button
          type="submit"
          className="btn btn-primary"
          disabled={busy || leaving !== null || !name.trim() || !url.trim()}
        >
          {busy ? "Wird hinzugefügt und getestet…" : "Hinzufügen und testen"}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy || leaving !== null || !name.trim() || !url.trim()}
          onClick={() => {
            setError(null);
            void signIn("form", { name: name.trim(), url: url.trim() });
          }}
        >
          {leaving ? "Öffnet die Anmeldung…" : "Ohne Token anmelden"}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Abbrechen
        </button>
      </div>
    </form>
  );
}
