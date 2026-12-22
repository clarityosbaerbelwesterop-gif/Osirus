import "server-only";
import type { ProductIdentity } from "../auth/bootstrap";
import { githubConnectorStatus } from "../connectors/github";
import {
  checkGithubHealth,
  healthSummary,
  isStale,
  lastGithubToolCall,
} from "../connectors/health";
import { connectorKeyConfigured } from "../connectors/crypto";
import { listMcpServers } from "../connectors/mcp-store";
import type { McpServerView, ServiceTile } from "../connectors/mcp-types";
import { platformStatuses } from "../connectors/platform";
import { tileAt, tileReady, TILES } from "../connectors/tiles";
import { listEndpoints } from "../webhooks/store";

/**
 * The services to connect with a tap, those that can be tapped first. Only
 * what a tile shows leaves the server: no address, no scope, no app.
 */
export function serviceTiles(
  servers: McpServerView[],
  usable: boolean,
): ServiceTile[] {
  return TILES.map((tile) => ({
    id: tile.id,
    name: tile.name,
    description: tile.description,
    ready: usable && tileReady(tile),
    serverId:
      servers.find(
        (server) => server.personal && tileAt(server.url)?.id === tile.id,
      )?.id ?? null,
  })).sort((a, b) => Number(b.ready) - Number(a.ready));
}

/**
 * Everything the Connections page shows. A connected GitHub token whose last
 * check is missing or stale is checked live first, so the page never reports
 * health it has not just observed.
 */
export async function loadConnections(identity: ProductIdentity) {
  const status = await githubConnectorStatus(identity).catch(() => ({
    status: "NOT_CONNECTED" as const,
  }));
  let health = null;
  let lastToolCallAt = null;
  if (status.status === "CONNECTED") {
    health = await healthSummary(identity, "github");
    if (isStale(health)) {
      await checkGithubHealth(identity).catch(() => null);
      health = await healthSummary(identity, "github");
    }
    lastToolCallAt = await lastGithubToolCall(identity);
  }
  let servers: McpServerView[] = [];
  let mcpAvailable = true;
  try {
    servers = await listMcpServers(identity);
  } catch {
    mcpAvailable = false;
  }
  const platforms = await Promise.all(
    (await platformStatuses(identity).catch(() => [])).map(
      async (platform) => ({
        ...platform,
        health:
          platform.status === "CONNECTED"
            ? await healthSummary(identity, platform.id).catch(() => null)
            : null,
      }),
    ),
  );
  let endpoints: Awaited<ReturnType<typeof listEndpoints>> = [];
  let webhooksAvailable = true;
  try {
    endpoints = await listEndpoints(identity);
  } catch {
    webhooksAvailable = false;
  }
  return {
    platforms,
    webhooks: { endpoints, available: webhooksAvailable },
    github: {
      status: status.status,
      login: status.status === "CONNECTED" ? status.login : null,
      scopes: status.status === "CONNECTED" ? status.scopes : [],
      connectedAt: status.status === "CONNECTED" ? status.connectedAt : null,
      health,
      lastToolCallAt,
    },
    mcp: { servers, available: mcpAvailable },
    services: serviceTiles(servers, mcpAvailable && connectorKeyConfigured()),
  };
}
