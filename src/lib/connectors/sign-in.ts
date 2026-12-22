import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { ProductIdentity } from "../auth/bootstrap";
import { queryAs } from "../db/client";
import { publicSiteUrl } from "@/app/site-url";
import { checkOutboundUrl } from "../security/outbound";
import { decryptSecret, encryptSecret } from "./crypto";
import {
  addMcpServer,
  checkMcpServer,
  personalServers,
  removeMcpServer,
} from "./mcp-store";
import {
  assertIssuer,
  authorizationUrl,
  clientFor,
  findSignIn,
  newProof,
  OAuthError,
  redeemCode,
  type OAuthClient,
  type SignInTarget,
} from "./oauth-client";
import { saveTokens } from "./oauth-tokens";
import { registeredApp, TILES } from "./tiles";

// Connecting a service by signing in to it: from the tap on a tile, over the
// service's own page, back to a connection that has answered a live call.
//
// A sign-in under way is one row of the person who started it. It is found
// by the hash of its `state`, only by that person, only for ten minutes and
// only once: an answer that someone else started, or that comes twice,
// leads nowhere.

const FLOW_MINUTES = 10;

export const CALLBACK_PATH = "/api/mcp/oauth/callback";
export const CLIENT_DOCUMENT_PATH = "/api/mcp/oauth/client";

type Flow = {
  name: string;
  url: string;
  target: SignInTarget;
  client: OAuthClient;
  verifier: string;
  redirectUri: string;
};

/** What to connect: a tile, any server by address, or one again. */
export type SignInRequest =
  { tile: string } | { name: string; url: string } | { serverId: string };

const hash = (state: string) =>
  createHash("sha256").update(state).digest("base64url");

const context = (workspaceId: string) =>
  ({ purpose: "mcp-oauth-flow", workspaceId }) as const;

/**
 * Who Osirus is, for authorization servers that read it themselves. Only
 * the public site can be read from outside: a preview registers instead.
 */
export function clientDocument(origin: string) {
  const at = (path: string) => new URL(path, origin).toString();
  return {
    client_id: at(CLIENT_DOCUMENT_PATH),
    client_name: "Osirus",
    client_uri: at("/"),
    logo_uri: at("/icon.svg"),
    policy_uri: at("/legal/privacy"),
    tos_uri: at("/legal/terms"),
    redirect_uris: [at(CALLBACK_PATH)],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    application_type: "web",
  };
}

/** An address as the store keeps it, so that equal ones compare equal. */
const written = (url: string) => checkOutboundUrl(url).toString();

const tileAt = (url: string) =>
  TILES.find((entry) => written(entry.url) === url);

async function requested(identity: ProductIdentity, request: SignInRequest) {
  if ("tile" in request) {
    const tile = TILES.find((entry) => entry.id === request.tile);
    if (!tile) throw new OAuthError("not_offered");
    return { name: tile.name, url: written(tile.url), serverId: null, tile };
  }
  if ("url" in request) {
    const url = written(request.url);
    return { name: request.name, url, serverId: null, tile: tileAt(url) };
  }
  // Their own only: a server everyone uses must not answer as one person.
  const server = (await personalServers(identity)).find(
    (entry) => entry.id === request.serverId,
  );
  if (!server) throw new OAuthError("not_offered");
  return {
    name: server.name,
    url: server.url,
    serverId: server.id,
    tile: tileAt(server.url),
  };
}

/** The service's sign-in page for this person, and the wait for the answer. */
export async function startSignIn(
  identity: ProductIdentity,
  request: SignInRequest,
  origin: string,
) {
  const { name, url, serverId, tile } = await requested(identity, request);
  const app = tile ? registeredApp(tile) : null;
  if (tile?.app && !app) throw new OAuthError("client_required");
  const found = await findSignIn(url);
  const target = tile?.scope ? { ...found, scope: tile.scope } : found;
  const redirectUri = new URL(CALLBACK_PATH, origin).toString();
  const client = await clientFor(target.server, {
    registered: app,
    documentUrl:
      origin === publicSiteUrl().origin
        ? new URL(CLIENT_DOCUMENT_PATH, origin).toString()
        : null,
    redirectUri,
  });
  const { verifier, challenge } = newProof();
  const state = randomBytes(32).toString("base64url");
  const flow: Flow = { name, url, target, client, verifier, redirectUri };
  await queryAs(
    identity.userId,
    `delete from osirus.mcp_oauth_flows
      where user_id = $1::uuid and expires_at < now()`,
    [identity.userId],
  );
  await queryAs(
    identity.userId,
    `insert into osirus.mcp_oauth_flows
       (state_hash, user_id, organization_id, workspace_id, server_id,
        flow_sealed, expires_at)
     values ($1, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6,
             now() + interval '${FLOW_MINUTES} minutes')`,
    [
      hash(state),
      identity.userId,
      identity.organizationId,
      identity.workspaceId,
      serverId,
      encryptSecret(JSON.stringify(flow), context(identity.workspaceId)),
    ],
  );
  return authorizationUrl({
    target,
    client,
    redirectUri,
    state,
    challenge,
    extra: tile?.extra,
  });
}

export type SignInAnswer = {
  state: string | null;
  code: string | null;
  error: string | null;
  iss: string | null;
};

/** A name this person has not given another connection. */
function freeName(name: string, taken: string[]) {
  if (!taken.includes(name)) return name;
  for (let count = 2; ; count += 1) {
    const candidate = `${name.slice(0, 74)} (${count})`;
    if (!taken.includes(candidate)) return candidate;
  }
}

/**
 * The person is back from the service. Returns the connection and whether
 * it answered a live call: only then may the page say "verbunden".
 */
export async function finishSignIn(
  identity: ProductIdentity,
  answer: SignInAnswer,
) {
  const rows = answer.state
    ? await queryAs<{
        organization_id: string;
        workspace_id: string;
        server_id: string | null;
        flow_sealed: string;
      }>(
        identity.userId,
        `delete from osirus.mcp_oauth_flows
          where state_hash = $1 and user_id = $2::uuid and expires_at > now()
          returning organization_id, workspace_id, server_id, flow_sealed`,
        [hash(answer.state), identity.userId],
      )
    : [];
  const row = rows[0];
  if (!row) throw new OAuthError("invalid_grant");
  // The workspace the sign-in was started in, whichever is open now.
  const owner: ProductIdentity = {
    ...identity,
    organizationId: row.organization_id,
    workspaceId: row.workspace_id,
  };
  const flow = JSON.parse(
    decryptSecret(row.flow_sealed, context(row.workspace_id)),
  ) as Flow;

  assertIssuer(flow.target.server, answer.iss);
  if (answer.error)
    throw new OAuthError(
      answer.error === "access_denied" ? "denied" : "rejected",
    );
  if (!answer.code) throw new OAuthError("invalid_response");
  const tokens = await redeemCode({
    server: flow.target.server,
    client: flow.client,
    code: answer.code,
    verifier: flow.verifier,
    redirectUri: flow.redirectUri,
    resource: flow.target.resource,
  });

  const mine = row.server_id ? [] : await personalServers(owner);
  // The same service again is a renewed sign-in, not a second connection.
  const known =
    row.server_id ?? mine.find((server) => server.url === flow.url)?.id;
  const serverId =
    known ??
    (await addMcpServer(owner, {
      name: freeName(
        flow.name,
        mine.map((server) => server.name),
      ),
      url: flow.url,
      personal: true,
    }));
  try {
    await saveTokens(owner, serverId, {
      target: flow.target,
      client: flow.client,
      tokens,
    });
  } catch (error) {
    if (!known) await removeMcpServer(owner, serverId).catch(() => false);
    throw error;
  }
  const checked = await checkMcpServer(owner, serverId);
  return { serverId, name: flow.name, works: checked?.ok === true };
}
