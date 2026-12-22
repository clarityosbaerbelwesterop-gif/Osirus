import "server-only";
import type { ArmId } from "../arms/types";
import type { ProductIdentity } from "../auth/bootstrap";
import { queryAs } from "../db/client";
import { recordSecurityEvent } from "../security/events";
import { checkOutboundUrl, OutboundBlockedError } from "../security/outbound";
import {
  discoverTools,
  mcpInitialize,
  namespacedId,
  toolFromDiscovery,
  type McpServer,
} from "../tools/mcp";
import type { ToolDefinition } from "../tools/registry";
import { decryptSecret, encryptSecret } from "./crypto";
import { recordHealth } from "./health";
import type { McpServerView, McpToolView } from "./mcp-types";
import { endAccess, signInFor } from "./oauth-tokens";

// MCP servers a workspace connected, and the tools found on them.
//
// A server is added disabled-by-default at the tool level: discovery lists
// its tools, a person reviews each one and enables it explicitly. Every MCP
// tool is external and high risk (the table enforces it), so each call still
// needs an approval. If a server changes a tool's description after it was
// reviewed, the tool is switched off until someone reviews it again -- a
// server cannot quietly turn an approved tool into a different one.
//
// "Changes" means the whole definition: name, description and the full input
// schema, hashed into a fingerprint kept in input_schema (jsonb, so no schema
// migration). The fingerprint is re-checked on every health check and again
// right before every call; approvals are bound to it as well.
//
// A server is the workspace's, or personal (owner_user_id): one a person
// signed in to answers as that person, so only they see it and use it. The
// database policy says so (045); the queries here say it again.

const ALL_ARMS: ArmId[] = [
  "general",
  "thinking",
  "coding",
  "research",
  "math_science",
  "building",
];

export type { McpServerView, McpToolView };

type ServerRow = {
  id: string;
  name: string;
  url: string;
  /** The full address when it carries a secret; url is then masked. */
  url_sealed?: string | null;
  credential_reference: string | null;
  owner_user_id: string | null;
  sign_in: "active" | "expired" | null;
  enabled: boolean;
  status: McpServerView["status"];
  server_name: string | null;
  server_version: string | null;
  last_checked_at: Date | string | null;
  last_ok_at: Date | string | null;
  last_latency_ms: number | null;
  last_error: string | null;
};

type ToolRow = {
  id: string;
  server_id: string;
  name: string;
  description: string;
  input_schema: {
    parameters?: string[];
    fingerprint?: string;
    flagged?: boolean;
    effectHint?: "reads" | "writes" | null;
  } | null;
  enabled: boolean;
  reviewed_at: Date | string | null;
  reads_only: boolean;
};

/** Every column of a server the code below reads, as `s`. */
const SERVER_COLUMNS = `s.id, s.name, s.url, s.url_sealed,
            s.credential_reference, s.owner_user_id, s.enabled, s.status,
            s.server_name, s.server_version, s.last_checked_at, s.last_ok_at,
            s.last_latency_ms, s.last_error,
            (select c.status from osirus.mcp_oauth_connections c
              where c.server_id = s.id) as sign_in`;

/** The workspace's servers and this person's own; $1 is the person. */
const VISIBLE = "(s.owner_user_id is null or s.owner_user_id = $1::uuid)";

/** A path segment that reads like a key rather than a word or an id. */
function secretLooking(segment: string) {
  return (
    segment.length >= 20 &&
    /^[A-Za-z0-9_\-.~]+$/.test(segment) &&
    /[0-9]/.test(segment) &&
    /[A-Za-z]/.test(segment)
  );
}

/**
 * The URL as shown to people and written to the data export: query values,
 * user and password masked, and path segments that look like keys, because
 * MCP servers often take an API key in one of those places and nothing may
 * echo it back.
 */
export function displayUrl(raw: string) {
  try {
    const url = new URL(raw);
    for (const key of [...new Set(url.searchParams.keys())])
      url.searchParams.set(key, "***");
    if (url.username) url.username = "***";
    if (url.password) url.password = "***";
    url.pathname = url.pathname
      .split("/")
      .map((segment) => (secretLooking(segment) ? "***" : segment))
      .join("/");
    url.hash = "";
    return url.toString().replaceAll("%2A%2A%2A", "***");
  } catch {
    return "(invalid URL)";
  }
}

const iso = (value: Date | string | null) =>
  value ? new Date(value).toISOString() : null;

/** The stable, readable server id used inside namespaced tool ids. */
export function serverSlug(server: { id: string; name: string }) {
  const base = server.name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "")
    .slice(0, 32);
  return `${base || "server"}-${server.id.slice(0, 6)}`;
}

function publicError(error: unknown) {
  if (error instanceof OutboundBlockedError)
    return `Blocked: ${error.reason.replaceAll("_", " ")}`;
  const message = error instanceof Error ? error.message : String(error);
  if (message === "oauth_invalid_grant")
    return "Die Anmeldung ist abgelaufen. Melde dich neu an.";
  if (message.startsWith("mcp_unauthorized"))
    return "The server rejected the credentials.";
  if (message.startsWith("mcp_transport_failed"))
    return `The server answered with HTTP ${message.split(":")[1]}.`;
  if (message.startsWith("mcp_error")) return "The server returned an error.";
  if (message === "mcp_invalid_response")
    return "The server's answer was not valid MCP.";
  if (/abort|timeout/i.test(message))
    return "The server did not answer in time.";
  return "The server could not be reached.";
}

export async function listMcpServers(
  identity: ProductIdentity,
): Promise<McpServerView[]> {
  const [servers, tools, calls] = await Promise.all([
    queryAs<ServerRow>(
      identity.userId,
      `select ${SERVER_COLUMNS}
         from osirus.mcp_servers s
        where s.workspace_id = $2::uuid and ${VISIBLE}
        order by s.created_at`,
      [identity.userId, identity.workspaceId],
    ),
    queryAs<ToolRow>(
      identity.userId,
      `select id, server_id, name, description, input_schema, enabled,
              reviewed_at, reads_only
         from osirus.mcp_server_tools
        where workspace_id = $1::uuid
        order by name`,
      [identity.workspaceId],
    ),
    queryAs<{ prefix: string; at: Date | string }>(
      identity.userId,
      `select split_part(tool_name, '/', 1) as prefix, max(created_at) as at
         from osirus.tool_calls
        where workspace_id = $1::uuid
          and tool_name like 'mcp:%'
          and status = 'completed'
        group by 1`,
      [identity.workspaceId],
    ),
  ]);
  const lastCall = new Map(calls.map((row) => [row.prefix, iso(row.at)]));
  return servers.map((server) => {
    const own = tools.filter((tool) => tool.server_id === server.id);
    return {
      id: server.id,
      name: server.name,
      url: displayUrl(server.url),
      hasToken: Boolean(server.credential_reference),
      personal: server.owner_user_id !== null,
      signIn: server.sign_in,
      enabled: server.enabled,
      status: server.status,
      serverName: server.server_name,
      serverVersion: server.server_version,
      lastCheckedAt: iso(server.last_checked_at),
      lastOkAt: iso(server.last_ok_at),
      lastLatencyMs: server.last_latency_ms,
      lastError: server.last_error,
      toolCount: own.length,
      enabledToolCount: own.filter((tool) => tool.enabled).length,
      lastToolCallAt: lastCall.get(`mcp:${serverSlug(server)}`) ?? null,
      tools: own.map((tool) => ({
        id: tool.id,
        name: tool.name,
        description: tool.description,
        parameters: tool.input_schema?.parameters ?? [],
        enabled: tool.enabled,
        reviewedAt: iso(tool.reviewed_at),
        risk: "high" as const,
        ...(tool.input_schema?.flagged ? { flagged: true } : {}),
        readsOnly: tool.reads_only === true,
        ...(tool.input_schema?.effectHint === "reads"
          ? { serverSaysReads: true }
          : {}),
      })),
    };
  });
}

export async function addMcpServer(
  identity: ProductIdentity,
  input: {
    name: string;
    url: string;
    token?: string | null;
    /** The person's own, not the workspace's. */
    personal?: boolean;
  },
) {
  const full = checkOutboundUrl(input.url).toString();
  // A key in the address (query, user info, key-like path segment) is
  // sealed; the database keeps the masked address for display.
  const shown = displayUrl(full);
  const url = shown === full ? full : shown;
  const urlSealed =
    shown === full
      ? null
      : encryptSecret(full, {
          purpose: "mcp-url",
          workspaceId: identity.workspaceId,
        });
  const sealed = input.token
    ? encryptSecret(input.token, {
        purpose: "mcp",
        workspaceId: identity.workspaceId,
      })
    : null;
  const rows = await queryAs<{ id: string }>(
    identity.userId,
    `insert into osirus.mcp_servers
       (organization_id, workspace_id, name, url, url_sealed,
        credential_reference, created_by, owner_user_id)
     values ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::uuid, $8::uuid)
     returning id`,
    [
      identity.organizationId,
      identity.workspaceId,
      input.name.trim(),
      url,
      urlSealed,
      sealed,
      identity.userId,
      input.personal ? identity.userId : null,
    ],
  );
  return rows[0]!.id;
}

export async function removeMcpServer(identity: ProductIdentity, id: string) {
  // While its tokens are still there to be ended at the service.
  await endAccess(identity, id);
  const rows = await queryAs<{ id: string }>(
    identity.userId,
    `delete from osirus.mcp_servers
      where id = $1::uuid and workspace_id = $2::uuid
      returning id`,
    [id, identity.workspaceId],
  );
  return rows.length > 0;
}

export async function setMcpServerEnabled(
  identity: ProductIdentity,
  id: string,
  enabled: boolean,
) {
  const rows = await queryAs<{ id: string }>(
    identity.userId,
    `update osirus.mcp_servers set enabled = $3, updated_at = now()
      where id = $1::uuid and workspace_id = $2::uuid
      returning id`,
    [id, identity.workspaceId, enabled],
  );
  return rows.length > 0;
}

/**
 * Enable or disable one tool. Enabling records who reviewed it and when; the
 * database refuses an enabled tool without a review. Disabling also ends a
 * "only reads" confirmation: switched on again, the tool asks again.
 */
export async function setMcpToolEnabled(
  identity: ProductIdentity,
  input: { serverId: string; toolId: string; enabled: boolean },
) {
  const rows = await queryAs<{ id: string }>(
    identity.userId,
    `update osirus.mcp_server_tools
        set enabled = $4,
            reviewed_by = case when $4 then $5::uuid else reviewed_by end,
            reviewed_at = case when $4 then now() else reviewed_at end,
            reads_only = case when $4 then reads_only else false end
      where id = $1::uuid and server_id = $2::uuid and workspace_id = $3::uuid
      returning id`,
    [
      input.toolId,
      input.serverId,
      identity.workspaceId,
      input.enabled,
      identity.userId,
    ],
  );
  return rows.length > 0;
}

/**
 * Confirm (or take back) that one enabled, reviewed tool only reads. A bot
 * may then call it on its own; everything else it does still waits for an
 * approval. False when the tool is not enabled: there is nothing to confirm.
 */
export async function setMcpToolReadsOnly(
  identity: ProductIdentity,
  input: { serverId: string; toolId: string; readsOnly: boolean },
) {
  const rows = await queryAs<{ id: string }>(
    identity.userId,
    `update osirus.mcp_server_tools
        set reads_only = $4
      where id = $1::uuid and server_id = $2::uuid and workspace_id = $3::uuid
        and enabled and reviewed_at is not null
      returning id`,
    [input.toolId, input.serverId, identity.workspaceId, input.readsOnly],
  );
  return rows.length > 0;
}

async function loadServer(identity: ProductIdentity, id: string) {
  const rows = await queryAs<ServerRow>(
    identity.userId,
    `select ${SERVER_COLUMNS}
       from osirus.mcp_servers s
      where s.id = $2::uuid and s.workspace_id = $3::uuid and ${VISIBLE}`,
    [identity.userId, id, identity.workspaceId],
  );
  return rows[0] ?? null;
}

const addressOf = (row: ServerRow, workspaceId: string) =>
  row.url_sealed
    ? decryptSecret(row.url_sealed, { purpose: "mcp-url", workspaceId })
    : row.url;

/** Name and full address of one server, to sign in to it again. */
export async function mcpServerAddress(identity: ProductIdentity, id: string) {
  const row = await loadServer(identity, id);
  return row
    ? { name: row.name, url: addressOf(row, identity.workspaceId) }
    : null;
}

/** The servers this person signed in to in this workspace. */
export async function personalServers(identity: ProductIdentity) {
  const rows = await queryAs<ServerRow>(
    identity.userId,
    `select ${SERVER_COLUMNS}
       from osirus.mcp_servers s
      where s.owner_user_id = $1::uuid and s.workspace_id = $2::uuid`,
    [identity.userId, identity.workspaceId],
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    url: addressOf(row, identity.workspaceId),
  }));
}

function toServer(
  row: ServerRow,
  identity: Pick<ProductIdentity, "userId" | "workspaceId">,
): McpServer {
  const { workspaceId } = identity;
  return {
    id: serverSlug(row),
    url: addressOf(row, workspaceId),
    ...(row.sign_in ? { signIn: signInFor(identity, row.id) } : {}),
    token: row.credential_reference
      ? decryptSecret(row.credential_reference, { purpose: "mcp", workspaceId })
      : undefined,
  };
}

/**
 * Test the connection and refresh the tool list. Records health either way.
 * Returns what changed so the person can see it.
 */
export async function checkMcpServer(identity: ProductIdentity, id: string) {
  const row = await loadServer(identity, id);
  if (!row) return null;
  const server = toServer(row, identity);
  // The security log is the workspace's: a personal connection stays unnamed.
  const logged = row.owner_user_id ? "(personal)" : row.name;
  const started = Date.now();
  try {
    const info = await mcpInitialize(server);
    const tools = await discoverTools({ server });
    const latency = Date.now() - started;
    const existing = await queryAs<ToolRow>(
      identity.userId,
      `select id, server_id, name, description, input_schema, enabled,
              reviewed_at, reads_only
         from osirus.mcp_server_tools where server_id = $1::uuid`,
      [row.id],
    );
    const byName = new Map(existing.map((tool) => [tool.name, tool]));
    let added = 0;
    let changed = 0;
    let flagged = 0;
    for (const tool of tools) {
      if (tool.flagged) flagged += 1;
      const previous = byName.get(tool.remoteName);
      byName.delete(tool.remoteName);
      const stored = JSON.stringify({
        parameters: tool.parameters,
        fingerprint: tool.fingerprint,
        flagged: tool.flagged,
        effectHint: tool.effectHint ?? null,
      });
      if (!previous) {
        added += 1;
        await queryAs(
          identity.userId,
          `insert into osirus.mcp_server_tools
             (organization_id, workspace_id, server_id, name, description, input_schema)
           values ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::jsonb)
           on conflict (server_id, name) do nothing`,
          [
            identity.organizationId,
            identity.workspaceId,
            row.id,
            tool.remoteName,
            tool.description,
            stored,
          ],
        );
        continue;
      }
      const known = previous.input_schema?.fingerprint;
      // Rows from before fingerprints: what the reviewer saw was the
      // description and the parameter names. If both are unchanged the
      // fingerprint is recorded and the review stands; otherwise it is void.
      const legacyUnchanged =
        !known &&
        previous.description === tool.description &&
        JSON.stringify(previous.input_schema?.parameters ?? []) ===
          JSON.stringify(tool.parameters);
      if (known === tool.fingerprint || legacyUnchanged) {
        const hint = tool.effectHint ?? null;
        if (!known || (previous.input_schema?.effectHint ?? null) !== hint)
          await queryAs(
            identity.userId,
            // The server's hint is not part of the fingerprint. When it now
            // says the tool writes, a "only reads" confirmation ends: the
            // person decides again with what the server says now.
            `update osirus.mcp_server_tools
                set input_schema = $2::jsonb,
                    reads_only = reads_only and not $3
              where id = $1::uuid`,
            [previous.id, stored, hint === "writes"],
          );
        continue;
      }
      changed += 1;
      await queryAs(
        identity.userId,
        `update osirus.mcp_server_tools
            set description = $2, input_schema = $3::jsonb,
                enabled = false, reviewed_at = null, reviewed_by = null,
                reads_only = false
          where id = $1::uuid`,
        [previous.id, tool.description, stored],
      );
    }
    const removed = [...byName.values()];
    for (const tool of removed) {
      await queryAs(
        identity.userId,
        "delete from osirus.mcp_server_tools where id = $1::uuid",
        [tool.id],
      );
    }
    await queryAs(
      identity.userId,
      `update osirus.mcp_servers
          set status = 'healthy', server_name = $2, server_version = $3,
              last_checked_at = now(), last_ok_at = now(),
              last_latency_ms = $4, last_error = null, updated_at = now()
        where id = $1::uuid`,
      [row.id, info.name, info.version, latency],
    );
    await recordHealth(identity, `mcp:${row.id}`, {
      ok: true,
      latencyMs: latency,
      error: null,
    });
    if (flagged)
      await recordSecurityEvent(identity, {
        kind: "prompt_injection_neutralized",
        severity: "warning",
        summary: `${flagged} tool description${flagged === 1 ? "" : "s"} from MCP server "${logged}" contained instructions aimed at the agent. They were neutralized and are shown as untrusted.`,
        detail: { server: logged },
      });
    return {
      ok: true as const,
      latencyMs: latency,
      toolCount: tools.length,
      added,
      changed,
      removed: removed.length,
      flagged,
    };
  } catch (error) {
    const message = publicError(error);
    const latency = Date.now() - started;
    await queryAs(
      identity.userId,
      `update osirus.mcp_servers
          set status = 'failed', last_checked_at = now(),
              last_latency_ms = $2, last_error = $3, updated_at = now()
        where id = $1::uuid`,
      [row.id, latency, message],
    );
    await recordHealth(identity, `mcp:${row.id}`, {
      ok: false,
      latencyMs: latency,
      error: message,
    });
    if (error instanceof OutboundBlockedError)
      await recordSecurityEvent(identity, {
        kind: "outbound_blocked",
        severity: "warning",
        summary: `A request to MCP server "${logged}" was blocked: ${error.reason.replaceAll("_", " ")}.`,
        detail: { server: logged, reason: error.reason },
      });
    return { ok: false as const, latencyMs: latency, error: message };
  }
}

/** Switch off a tool whose definition changed after it was reviewed. */
async function voidReview(
  identity: Pick<ProductIdentity, "userId" | "workspaceId">,
  serverId: string,
  toolName: string,
) {
  const rows = await queryAs<{ organization_id: string }>(
    identity.userId,
    `update osirus.mcp_server_tools
        set enabled = false, reviewed_at = null, reviewed_by = null,
            reads_only = false
      where server_id = $1::uuid and name = $2 and workspace_id = $3::uuid
      returning organization_id`,
    [serverId, toolName, identity.workspaceId],
  );
  if (rows[0])
    await recordSecurityEvent(
      {
        userId: identity.userId,
        organizationId: rows[0].organization_id,
        workspaceId: identity.workspaceId,
      },
      {
        kind: "tool_denied",
        severity: "warning",
        summary: `The MCP tool "${toolName.slice(0, 80)}" changed after it was reviewed. It was not run and is switched off until someone reviews it again.`,
        detail: { tool: toolName.slice(0, 128) },
      },
    );
}

/**
 * Enabled, reviewed tools on enabled servers, as registry definitions. A
 * tool without a recorded fingerprint (reviewed before fingerprints existed
 * and not checked since) is not offered until the server is checked again.
 */
export async function mcpToolsForWorkspace(
  identity: Pick<ProductIdentity, "userId" | "workspaceId">,
): Promise<ToolDefinition[]> {
  const rows = await queryAs<
    ServerRow & {
      tool_name: string;
      tool_description: string;
      parameters: string[] | null;
      fingerprint: string | null;
      reads_only: boolean;
    }
  >(
    identity.userId,
    `select ${SERVER_COLUMNS},
            t.name as tool_name, t.description as tool_description,
            coalesce((select array_agg(value) from jsonb_array_elements_text(t.input_schema -> 'parameters')), '{}') as parameters,
            t.input_schema ->> 'fingerprint' as fingerprint,
            t.reads_only
       from osirus.mcp_server_tools t
       join osirus.mcp_servers s on s.id = t.server_id
      where t.workspace_id = $2::uuid
        and t.enabled and t.reviewed_at is not null
        and s.enabled and ${VISIBLE}`,
    [identity.userId, identity.workspaceId],
  );
  return rows
    .filter((row) => Boolean(row.fingerprint))
    .map((row) => {
      const server = toServer(row, identity);
      const tool = toolFromDiscovery({
        tool: {
          id: namespacedId(server.id, row.tool_name),
          serverId: server.id,
          remoteName: row.tool_name,
          description: row.tool_description,
          parameters: row.parameters ?? [],
          flagged: false,
          fingerprint: row.fingerprint!,
        },
        server,
        arms: ALL_ARMS,
        onChanged: () => voidReview(identity, row.id, row.tool_name),
      });
      // Still external and high risk: only a bot's work loop reads this,
      // to call a confirmed read without a card.
      return {
        ...tool,
        confirmedReadOnly: row.reads_only === true,
      } as ToolDefinition;
    });
}
