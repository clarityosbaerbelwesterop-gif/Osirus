import "server-only";
import { checkOutboundUrl } from "../security/outbound";

// The services a person connects with one tap: they sign in at the service,
// and a bot then works with it as them.
//
// Every address was called on 2026-12-22 and answered as an MCP server that
// names its sign-in (protected resource metadata, RFC 9728). An address
// nobody checked does not belong here. Three of them take any client that
// describes itself; the others want an app registered beforehand, which is
// the operator's to do: without its id and secret the tile says "Bald
// verfügbar" and cannot be tapped.

export type Tile = {
  id: string;
  name: string;
  description: string;
  url: string;
  /** Names of the environment variables: <name>_CLIENT_ID and _SECRET. */
  app?: string;
  /**
   * What to ask for where the server's own list is wider than the work
   * needs. Without it the server's list counts.
   */
  scope?: string;
  /** What this sign-in page needs on top. */
  extra?: Record<string, string>;
};

const google = (...scopes: string[]) => ({
  app: "OSIRUS_OAUTH_GOOGLE",
  scope: scopes
    .map((name) => `https://www.googleapis.com/auth/${name}`)
    .join(" "),
  // Google hands out a refresh token only when asked like this.
  extra: { access_type: "offline", prompt: "consent" },
});

export const TILES: readonly Tile[] = [
  {
    id: "gmail",
    name: "Gmail",
    description: "E-Mails lesen, beantworten und senden",
    url: "https://gmailmcp.googleapis.com/mcp/v1",
    ...google("gmail.readonly", "gmail.compose"),
  },
  {
    id: "google-calendar",
    name: "Google Kalender",
    description: "Termine finden, anlegen und verschieben",
    url: "https://calendarmcp.googleapis.com/mcp/v1",
    ...google("calendar.calendarlist.readonly", "calendar.events"),
  },
  {
    id: "google-drive",
    name: "Google Drive",
    description: "Dateien finden und lesen, neue anlegen",
    url: "https://drivemcp.googleapis.com/mcp/v1",
    ...google("drive.readonly", "drive.file"),
  },
  {
    id: "notion",
    name: "Notion",
    description: "Seiten und Datenbanken lesen und bearbeiten",
    url: "https://mcp.notion.com/mcp",
  },
  {
    id: "linear",
    name: "Linear",
    description: "Aufgaben und Projekte lesen und bearbeiten",
    url: "https://mcp.linear.app/mcp",
  },
  {
    id: "atlassian",
    name: "Jira und Confluence",
    description: "Vorgänge und Seiten lesen und bearbeiten",
    url: "https://mcp.atlassian.com/v1/mcp",
  },
  {
    id: "slack",
    name: "Slack",
    description: "Nachrichten suchen, lesen und senden",
    url: "https://mcp.slack.com/mcp",
    app: "OSIRUS_OAUTH_SLACK",
  },
  {
    id: "asana",
    name: "Asana",
    description: "Aufgaben und Projekte lesen und bearbeiten",
    url: "https://mcp.asana.com/v2/mcp",
    app: "OSIRUS_OAUTH_ASANA",
  },
  {
    id: "hubspot",
    name: "HubSpot",
    description: "Kontakte, Firmen und Deals lesen und bearbeiten",
    url: "https://mcp.hubspot.com",
    app: "OSIRUS_OAUTH_HUBSPOT",
  },
];

/** The tile of a server, however its address is written. */
export function tileAt(url: string) {
  const written = checkOutboundUrl(url).toString();
  return TILES.find(
    (tile) => checkOutboundUrl(tile.url).toString() === written,
  );
}

/** The app registered at the service, or null while the operator has none. */
export function registeredApp(
  tile: Tile,
  variables: Record<string, string | undefined> = process.env,
) {
  if (!tile.app) return null;
  const id = variables[`${tile.app}_CLIENT_ID`]?.trim();
  const secret = variables[`${tile.app}_CLIENT_SECRET`]?.trim();
  return id && secret ? { id, secret } : null;
}

/**
 * The secret of one of our own apps, by its id. Read where it is used and
 * never stored with a connection: replaced at the service and here, every
 * connection goes on with the new one.
 */
export function appSecret(
  clientId: string,
  variables?: Record<string, string | undefined>,
) {
  for (const tile of TILES) {
    const app = registeredApp(tile, variables);
    if (app?.id === clientId) return app.secret;
  }
  return null;
}

/** Whether a tap can lead anywhere. */
export function tileReady(
  tile: Tile,
  variables?: Record<string, string | undefined>,
) {
  return !tile.app || registeredApp(tile, variables) !== null;
}
