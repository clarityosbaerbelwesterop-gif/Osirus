"use client";

import { Plus, RefreshCw, Server, Trash2 } from "lucide-react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { McpServerView } from "@/lib/connectors/mcp-types";
import { mcpState, STATE_LABEL } from "@/lib/ui/connection-state";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { EmptyState } from "../ui/empty-state";
import { ConnectionCard } from "./connection-card";
import { send } from "./send";
import { ToolReview } from "./tool-review";

// The MCP manager: add a server with a fixed token, test it, and review what
// it offers. Every MCP tool asks before each call; the server has no say in
// that. The one exception is the person's own: a tool they confirm as "only
// reads" may be called by a bot without a card while it works on a message.

// Most people never add a server by hand: loaded when someone does.
const AddServerForm = dynamic(() =>
  import("./add-server-form").then((module) => module.AddServerForm),
);

function ServerCard({ server }: { server: McpServerView }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const state = mcpState(server);
  const stateInfo = server.enabled
    ? STATE_LABEL[state]
    : { label: "Deaktiviert", tone: "neutral" as const };
  const base = `/api/mcp/servers/${server.id}`;

  const run = async (key: string, action: () => Promise<{ ok: boolean }>) => {
    setBusy(key);
    setMessage(null);
    const result = await action();
    setBusy(null);
    if (!result.ok)
      setMessage("Das hat nicht geklappt. Versuch es noch einmal.");
    router.refresh();
  };

  return (
    <ConnectionCard
      icon={<Server size={20} />}
      name={server.name}
      stateLabel={stateInfo.label}
      stateTone={stateInfo.tone}
      identity={<span className="mono wrap-anywhere">{server.url}</span>}
      description={
        server.serverName ? (
          <p className="subtle">
            Meldet sich als „{server.serverName}
            {server.serverVersion ? ` ${server.serverVersion}` : ""}“ (Angabe
            des Servers)
          </p>
        ) : null
      }
      capabilities={[
        `${server.enabledToolCount} von ${server.toolCount} Werkzeugen erlaubt`,
      ]}
      health={{
        healthLabel:
          server.status === "unchecked"
            ? "Noch nicht geprüft"
            : server.status === "healthy"
              ? "Funktioniert"
              : "Fehlerhaft",
        healthTone:
          server.status === "healthy"
            ? "success"
            : server.status === "unchecked"
              ? "neutral"
              : "danger",
        lastCheckedAt: server.lastCheckedAt,
        latencyMs: server.lastLatencyMs,
        lastOkAt: server.lastOkAt,
        lastError: server.status === "healthy" ? null : server.lastError,
        lastToolCallAt: server.lastToolCallAt,
      }}
      actions={
        <>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={busy !== null}
            onClick={() =>
              void run("check", () => send(`${base}/check`, "POST"))
            }
          >
            <RefreshCw size={14} aria-hidden="true" />
            {busy === "check"
              ? "Wird getestet…"
              : "Testen und Werkzeuge finden"}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={busy !== null}
            onClick={() =>
              void run("toggle", () =>
                send(base, "PATCH", { enabled: !server.enabled }),
              )
            }
          >
            {server.enabled ? "Server deaktivieren" : "Server aktivieren"}
          </button>
          <ConfirmDialog
            trigger={
              <button
                type="button"
                className="btn btn-danger-quiet btn-sm"
                disabled={busy !== null}
              >
                <Trash2 size={14} aria-hidden="true" />
                Entfernen
              </button>
            }
            title={`${server.name} entfernen?`}
            description="Osirus löscht den Server, sein gespeichertes Token und seine Werkzeugliste. Seine Werkzeuge stehen Läufen ab sofort nicht mehr zur Verfügung."
            confirmLabel="Server entfernen"
            onConfirm={() => void run("remove", () => send(base, "DELETE"))}
          />
        </>
      }
    >
      {message ? (
        <p className="field-error" role="alert">
          {message}
        </p>
      ) : null}
      {server.tools.length ? (
        <ToolReview serverId={server.id} tools={server.tools} />
      ) : server.status === "healthy" ? (
        <p className="subtle">Der Server bietet keine Werkzeuge an.</p>
      ) : null}
    </ConnectionCard>
  );
}

export function McpManager({
  servers,
  available,
}: {
  servers: McpServerView[];
  available: boolean;
}) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  if (!available)
    return (
      <EmptyState icon={Server} title="MCP-Server sind noch nicht verfügbar">
        Diese Installation ist noch nicht für MCP-Server aktualisiert.
      </EmptyState>
    );
  return (
    <div className="stack">
      {servers.map((server) => (
        <ServerCard key={server.id} server={server} />
      ))}
      {adding ? (
        <AddServerForm
          onDone={() => {
            setAdding(false);
            router.refresh();
          }}
          onCancel={() => setAdding(false)}
        />
      ) : servers.length ? (
        <div>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setAdding(true)}
          >
            <Plus size={16} aria-hidden="true" />
            MCP-Server hinzufügen
          </button>
        </div>
      ) : (
        <EmptyState
          icon={Server}
          title="Keine MCP-Server"
          action={
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setAdding(true)}
            >
              <Plus size={16} aria-hidden="true" />
              MCP-Server hinzufügen
            </button>
          }
        >
          Verbinde einen Model-Context-Protocol-Server, um Osirus mehr Werkzeuge
          zu geben. Du prüfst jedes Werkzeug, bevor Osirus es nutzen darf.
        </EmptyState>
      )}
    </div>
  );
}
