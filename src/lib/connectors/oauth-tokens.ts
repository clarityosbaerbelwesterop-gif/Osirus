import "server-only";
import type { ProductIdentity } from "../auth/bootstrap";
import { queryAs } from "../db/client";
import { notify } from "../product/notifications";
import type { McpSignIn } from "../tools/mcp";
import { decryptSecret, encryptSecret } from "./crypto";
import {
  OAuthError,
  refreshTokens,
  revokeTokens,
  type OAuthClient,
  type OAuthTokens,
  type SignInTarget,
} from "./oauth-client";
import { appSecret } from "./tiles";

// The tokens of the MCP servers a person signed in to: kept sealed, renewed
// before they run out, ended at the service when the connection is removed.
// A token leaves this file only as the bearer of a request to its own
// server: never to a model, a log, the browser or an error message.

/** Renewed this long before it runs out: a call may take a while. */
const EARLY_MS = 60_000;
/** How long one worker has for renewing before another may try. */
const RENEWAL_SECONDS = 30;
const WAIT_MS = 10_000;

type Identity = Pick<ProductIdentity, "userId" | "workspaceId">;

/** What renewing and ending an access needs; nothing in it is secret. */
type Details = {
  tokenEndpoint: string;
  revocationEndpoint: string | null;
  resource: string;
  clientId: string;
  authMethod: OAuthClient["authMethod"];
  scope: string | null;
};

type Sealed = {
  accessToken: string;
  refreshToken: string | null;
  /** Of a client registered for this connection alone. */
  clientSecret: string | null;
};

type Row = {
  server_name: string;
  organization_id: string;
  details: Details;
  tokens_sealed: string;
  expires_at: Date | string | null;
  status: "active" | "expired";
};

const context = (workspaceId: string) =>
  ({ purpose: "mcp-oauth", workspaceId }) as const;

const seal = (secrets: Sealed, workspaceId: string) =>
  encryptSecret(JSON.stringify(secrets), context(workspaceId));

const open = (row: Row, workspaceId: string) =>
  JSON.parse(decryptSecret(row.tokens_sealed, context(workspaceId))) as Sealed;

const clientOf = (details: Details, secrets: Sealed): OAuthClient => ({
  id: details.clientId,
  secret: appSecret(details.clientId) ?? secrets.clientSecret,
  authMethod: details.authMethod,
});

/** Keep what a sign-in gave, over what an earlier one did. */
export async function saveTokens(
  identity: Pick<ProductIdentity, "userId" | "workspaceId" | "organizationId">,
  serverId: string,
  given: { target: SignInTarget; client: OAuthClient; tokens: OAuthTokens },
) {
  const details: Details = {
    tokenEndpoint: given.target.server.tokenEndpoint,
    revocationEndpoint: given.target.server.revocationEndpoint,
    resource: given.target.resource,
    clientId: given.client.id,
    authMethod: given.client.authMethod,
    scope: given.tokens.scope ?? given.target.scope,
  };
  await queryAs(
    identity.userId,
    `insert into osirus.mcp_oauth_connections
       (server_id, organization_id, workspace_id, issuer, details,
        tokens_sealed, expires_at)
     values ($1::uuid, $2::uuid, $3::uuid, $4, $5::jsonb, $6, $7::timestamptz)
     on conflict (server_id) do update
        set issuer = excluded.issuer, details = excluded.details,
            tokens_sealed = excluded.tokens_sealed,
            expires_at = excluded.expires_at, status = 'active',
            renewing_until = null, updated_at = now()`,
    [
      serverId,
      identity.organizationId,
      identity.workspaceId,
      given.target.server.issuer,
      JSON.stringify(details),
      seal(
        {
          accessToken: given.tokens.accessToken,
          refreshToken: given.tokens.refreshToken,
          clientSecret: appSecret(given.client.id) ? null : given.client.secret,
        },
        identity.workspaceId,
      ),
      given.tokens.expiresAt
        ? new Date(given.tokens.expiresAt).toISOString()
        : null,
    ],
  );
}

async function load(identity: Identity, serverId: string) {
  const rows = await queryAs<Row>(
    identity.userId,
    `select s.name as server_name, c.organization_id, c.details,
            c.tokens_sealed, c.expires_at, c.status
       from osirus.mcp_oauth_connections c
       join osirus.mcp_servers s on s.id = c.server_id
      where c.server_id = $1::uuid and c.workspace_id = $2::uuid`,
    [serverId, identity.workspaceId],
  );
  const row = rows[0];
  if (!row) throw new OAuthError("invalid_grant");
  return row;
}

const runsOut = (row: Row) =>
  row.expires_at !== null &&
  new Date(row.expires_at).getTime() - EARLY_MS <= Date.now();

/** The access is over: only the person can sign in again. */
async function expire(identity: Identity, serverId: string, row: Row) {
  await queryAs(
    identity.userId,
    `update osirus.mcp_oauth_connections
        set status = 'expired', renewing_until = null, updated_at = now()
      where server_id = $1::uuid`,
    [serverId],
  );
  await notify(
    { ...identity, organizationId: row.organization_id },
    {
      kind: "connector_expired",
      title: `${row.server_name}: Anmeldung abgelaufen`,
      body: "Melde dich unter Verbindungen neu an, damit deine Bots wieder damit arbeiten können.",
      dedupeKey: `connector_expired:mcp:${serverId}:${new Date().toISOString().slice(0, 10)}`,
    },
  ).catch(() => false);
}

/**
 * A new token in place of `stale`. One worker renews, the others wait for
 * its result: a refresh token often counts once, and a second use of it can
 * end the whole access.
 */
async function renew(
  identity: Identity,
  serverId: string,
  stale: string,
): Promise<string> {
  const deadline = Date.now() + WAIT_MS;
  while (true) {
    const seen = await load(identity, serverId);
    if (seen.status === "expired") throw new OAuthError("invalid_grant");
    const current = open(seen, identity.workspaceId).accessToken;
    if (current !== stale && !runsOut(seen)) return current;

    const claimed = await queryAs<{ tokens_sealed: string }>(
      identity.userId,
      `update osirus.mcp_oauth_connections
          set renewing_until = now() + interval '${RENEWAL_SECONDS} seconds'
        where server_id = $1::uuid and status = 'active'
          and tokens_sealed = $2
          and (renewing_until is null or renewing_until < now())
        returning tokens_sealed`,
      [serverId, seen.tokens_sealed],
    );
    if (claimed.length) return renewClaimed(identity, serverId, seen);
    if (Date.now() >= deadline) throw new OAuthError("unreachable");
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function renewClaimed(identity: Identity, serverId: string, row: Row) {
  const secrets = open(row, identity.workspaceId);
  if (!secrets.refreshToken) {
    await expire(identity, serverId, row);
    throw new OAuthError("invalid_grant");
  }
  let fresh: OAuthTokens;
  try {
    fresh = await refreshTokens({
      server: row.details,
      client: clientOf(row.details, secrets),
      refreshToken: secrets.refreshToken,
      resource: row.details.resource,
    });
  } catch (error) {
    // Refused for good (the grant, or the client itself): sign in again.
    // Anything else may pass, so the next call tries once more.
    if (
      error instanceof OAuthError &&
      (error.code === "invalid_grant" || error.code === "rejected")
    ) {
      await expire(identity, serverId, row);
      throw new OAuthError("invalid_grant");
    }
    await queryAs(
      identity.userId,
      `update osirus.mcp_oauth_connections set renewing_until = null
        where server_id = $1::uuid`,
      [serverId],
    );
    throw error;
  }
  await queryAs(
    identity.userId,
    `update osirus.mcp_oauth_connections
        set tokens_sealed = $2, expires_at = $3::timestamptz,
            renewing_until = null, updated_at = now()
      where server_id = $1::uuid`,
    [
      serverId,
      seal(
        {
          accessToken: fresh.accessToken,
          refreshToken: fresh.refreshToken,
          clientSecret: secrets.clientSecret,
        },
        identity.workspaceId,
      ),
      fresh.expiresAt ? new Date(fresh.expiresAt).toISOString() : null,
    ],
  );
  return fresh.accessToken;
}

/** The bearer for calls to one server, as the MCP client asks for it. */
export function signInFor(identity: Identity, serverId: string): McpSignIn {
  let held: string | null = null;
  return {
    token: async () => {
      if (held) return held;
      const row = await load(identity, serverId);
      if (row.status === "expired") throw new OAuthError("invalid_grant");
      const { accessToken } = open(row, identity.workspaceId);
      held = runsOut(row)
        ? await renew(identity, serverId, accessToken)
        : accessToken;
      return held;
    },
    renew: async (stale) => {
      held = await renew(identity, serverId, stale);
      return held;
    },
  };
}

/**
 * End the access at the service, before the row that holds it goes. Best
 * effort: a service that is down must not keep a person from disconnecting.
 */
export async function endAccess(identity: Identity, serverId: string) {
  try {
    const row = await load(identity, serverId);
    const secrets = open(row, identity.workspaceId);
    return await revokeTokens({
      server: row.details,
      client: clientOf(row.details, secrets),
      tokens: secrets,
    });
  } catch {
    return false;
  }
}

/** End every access this person signed in to (their account goes). */
export async function endAllAccess(userId: string) {
  const rows = await queryAs<{ server_id: string; workspace_id: string }>(
    userId,
    `select c.server_id, c.workspace_id
       from osirus.mcp_oauth_connections c
       join osirus.mcp_servers s on s.id = c.server_id
      where s.owner_user_id = $1::uuid`,
    [userId],
  ).catch(() => []);
  await Promise.all(
    rows.map((row) =>
      endAccess({ userId, workspaceId: row.workspace_id }, row.server_id),
    ),
  );
}
