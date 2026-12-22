"use client";

import { RefreshCw, Unplug } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { McpServerView, ServiceTile } from "@/lib/connectors/mcp-types";
import type { Tone } from "@/lib/ui/labels";
import { undecided } from "@/lib/ui/tool-review";
import { Badge } from "../ui/badge";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { ConnectionCard } from "./connection-card";
import { send } from "./send";
import { ToolReview } from "./tool-review";
import { signInError, useSignIn } from "./use-sign-in";

// The services a person signs in to: a tap on a tile, the service's own
// sign-in page, and back to a connection a bot works with. They belong to
// the person alone.

/** What came of a sign-in, as the way back from the service tells it. */
export type SignInOutcome = {
  connected?: string;
  unanswered?: string;
  failed?: string;
};

const initial = (name: string) => name.trim().slice(0, 1).toUpperCase();

function stateOf(server: McpServerView): { label: string; tone: Tone } {
  if (server.signIn !== "active")
    return { label: "Anmeldung abgelaufen", tone: "danger" };
  if (server.status === "healthy")
    return { label: "Verbunden", tone: "success" };
  return { label: "Antwortet nicht", tone: "warning" };
}

function ServiceCard({
  server,
  tile,
}: {
  server: McpServerView;
  tile: ServiceTile | null;
}) {
  const router = useRouter();
  const { leaving, error, signIn } = useSignIn();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const state = stateOf(server);
  const signedIn = server.signIn === "active";
  const base = `/api/mcp/servers/${server.id}`;

  const run = async (key: string, path: string, method: string) => {
    setBusy(key);
    setMessage(null);
    const result = await send(path, method);
    setBusy(null);
    if (!result.ok)
      setMessage("Das hat nicht geklappt. Versuch es noch einmal.");
    router.refresh();
  };
  const waiting = busy !== null || leaving !== null;

  return (
    <ConnectionCard
      icon={<span className="conn-initial">{initial(server.name)}</span>}
      name={server.name}
      stateLabel={state.label}
      stateTone={state.tone}
      identity="Nur für dich"
      description={
        !signedIn ? (
          <p>
            {server.name} lässt Osirus nicht mehr hinein. Melde dich neu an,
            dann geht es mit denselben Einstellungen weiter.
          </p>
        ) : server.status !== "healthy" && server.lastError ? (
          <p>{server.lastError}</p>
        ) : null
      }
      capabilities={
        undecided(server.tools)
          ? undefined
          : [
              `${server.enabledToolCount} von ${server.toolCount} Werkzeugen erlaubt`,
            ]
      }
      actions={
        <>
          {signedIn ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={waiting}
              onClick={() => void run("check", `${base}/check`, "POST")}
            >
              <RefreshCw size={14} aria-hidden="true" />
              {busy === "check" ? "Wird geprüft…" : "Erneut prüfen"}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={waiting}
              onClick={() => void signIn(server.id, { serverId: server.id })}
            >
              {leaving ? `Öffnet ${server.name}…` : "Neu anmelden"}
            </button>
          )}
          <ConfirmDialog
            trigger={
              <button
                type="button"
                className="btn btn-danger-quiet btn-sm"
                disabled={waiting}
              >
                <Unplug size={14} aria-hidden="true" />
                Trennen
              </button>
            }
            title={`${server.name} trennen?`}
            description={`Osirus gibt den Zugriff bei ${server.name} zurück und löscht die Verbindung. Deine Bots können ab sofort nicht mehr damit arbeiten.`}
            confirmLabel="Trennen"
            onConfirm={() => void run("remove", base, "DELETE")}
          />
        </>
      }
    >
      {message || error ? (
        <p className="field-error" role="alert">
          {message ?? error}
        </p>
      ) : null}
      {server.tools.length ? (
        <ToolReview
          serverId={server.id}
          tools={server.tools}
          listed={tile !== null}
        />
      ) : null}
    </ConnectionCard>
  );
}

/** One line on what came of the sign-in, only as far as the page shows it. */
function Outcome({
  outcome,
  servers,
}: {
  outcome: SignInOutcome;
  servers: McpServerView[];
}) {
  if (outcome.failed)
    return (
      <p
        className={
          outcome.failed === "denied" ? "notice" : "notice notice-warning"
        }
        role="status"
      >
        {signInError(outcome.failed)}
      </p>
    );
  const server = servers.find(
    (entry) => entry.id === (outcome.connected ?? outcome.unanswered),
  );
  if (!server || server.signIn !== "active") return null;
  return server.status === "healthy" ? (
    <p className="notice notice-info" role="status">
      {server.name} ist verbunden.
      {undecided(server.tools) && server.tools.length
        ? " Sieh dir noch an, was deine Bots damit dürfen, und tippe auf „Übernehmen“."
        : " Deine Bots können damit arbeiten."}
    </p>
  ) : (
    <p className="notice notice-warning" role="status">
      Du bist bei {server.name} angemeldet, aber der Dienst antwortet noch
      nicht. Tippe gleich auf „Erneut prüfen“.
    </p>
  );
}

function TileFace({
  tile,
  state,
}: {
  tile: ServiceTile;
  state: React.ReactNode;
}) {
  return (
    <>
      <span className="conn-icon" aria-hidden="true">
        <span className="conn-initial">{initial(tile.name)}</span>
      </span>
      <span className="service-text">
        <span className="service-name">{tile.name}</span>
        <span className="service-about">{tile.description}</span>
      </span>
      <span className="service-state">{state}</span>
    </>
  );
}

export function Services({
  tiles,
  servers,
  outcome = {},
}: {
  tiles: ServiceTile[];
  /** The person's own connections. */
  servers: McpServerView[];
  outcome?: SignInOutcome;
}) {
  const { leaving, error, signIn } = useSignIn();
  const open = tiles.filter((tile) => !tile.serverId);
  return (
    <div className="stack">
      <Outcome outcome={outcome} servers={servers} />
      {servers.map((server) => (
        <ServiceCard
          key={server.id}
          server={server}
          tile={tiles.find((tile) => tile.serverId === server.id) ?? null}
        />
      ))}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <ul className="service-grid" aria-label="Dienste zum Verbinden">
        {open.map((tile) => (
          <li key={tile.id}>
            {tile.ready ? (
              <button
                type="button"
                className="service card"
                disabled={leaving !== null}
                onClick={() => void signIn(tile.id, { tile: tile.id })}
              >
                <TileFace
                  tile={tile}
                  state={leaving === tile.id ? "Öffnet…" : "Verbinden"}
                />
              </button>
            ) : (
              <div className="service service-later card">
                <TileFace tile={tile} state={<Badge>Bald verfügbar</Badge>} />
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
