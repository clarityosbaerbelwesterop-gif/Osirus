import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import {
  checkOutboundUrl,
  outboundFetch,
  OutboundBlockedError,
} from "../security/outbound";

// Signing in to an MCP server: OAuth 2.1 as the MCP specification of
// 2026-07-28 asks for it (basic/authorization, read 2026-12-22).
//
//   1. The server's 401, or its well-known address, names the protected
//      resource metadata (RFC 9728), and that the authorization server.
//   2. The authorization server's metadata (RFC 8414, else OpenID Connect
//      discovery) names its endpoints. It must be about the issuer asked.
//   3. The client: one registered beforehand, else the address of a public
//      document about Osirus (Client ID Metadata Document), else registered
//      on the spot (RFC 7591, deprecated but still common).
//   4. Authorization code with PKCE S256, `state`, `resource` (RFC 8707),
//      an exact redirect address and the issuer check of RFC 9207.
//
// This file is the protocol alone: no database, no session. Every request
// goes through the outbound guard, because a server a person typed in
// decides where all of these addresses point. Errors carry a code, never a
// token, a code or what a server wrote.

export type OAuthErrorCode =
  /** The server names no way to sign in. */
  | "not_offered"
  /** Its authorization server lacks PKCE S256 or a usable endpoint. */
  | "unsupported"
  /** It takes only clients registered beforehand. */
  | "client_required"
  /** The answer came from another authorization server than was asked. */
  | "issuer_mismatch"
  /** The person said no. */
  | "denied"
  /** The code or refresh token no longer counts: sign in again. */
  | "invalid_grant"
  | "rejected"
  | "unreachable"
  | "invalid_response";

export class OAuthError extends Error {
  constructor(readonly code: OAuthErrorCode) {
    super(`oauth_${code}`);
    this.name = "OAuthError";
  }
}

export type AuthorizationServer = {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint: string | null;
  revocationEndpoint: string | null;
  /** It takes the address of a metadata document as the client id. */
  metadataDocuments: boolean;
  /** It names itself in the answer (RFC 9207), so a missing name is wrong. */
  namesItself: boolean;
  authMethods: string[];
};

export type SignInTarget = {
  /** What the token is for: the resource the server says it is. */
  resource: string;
  scope: string | null;
  server: AuthorizationServer;
};

export type OAuthClient = {
  id: string;
  secret: string | null;
  authMethod: "none" | "client_secret_post" | "client_secret_basic";
};

export type OAuthTokens = {
  accessToken: string;
  refreshToken: string | null;
  /** Null when the server does not say. */
  expiresAt: number | null;
  scope: string | null;
};

const PROBE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "osirus", version: "1" },
  },
});

/** The parameters of a Bearer challenge (RFC 6750, RFC 9728). */
export function parseChallenge(header: string | null) {
  const at = header?.search(/\bbearer\b/i) ?? -1;
  if (at < 0) return { resourceMetadata: null, scope: null };
  const found = new Map<string, string>();
  for (const [, name, quoted, plain] of header!
    .slice(at + "bearer".length)
    .matchAll(/([a-z_]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,"]+))/gi))
    if (!found.has(name!.toLowerCase()))
      found.set(
        name!.toLowerCase(),
        (quoted ?? plain ?? "").replaceAll(/\\(.)/g, "$1"),
      );
  return {
    resourceMetadata: found.get("resource_metadata") || null,
    scope: found.get("scope") || null,
  };
}

async function request(url: string, init: Parameters<typeof outboundFetch>[1]) {
  try {
    return await outboundFetch(url, init);
  } catch (error) {
    if (error instanceof OutboundBlockedError) throw error;
    throw new OAuthError("unreachable");
  }
}

/** A JSON document, or null when this address has none. */
async function document(url: string): Promise<unknown> {
  const answer = await request(url, {
    headers: { accept: "application/json" },
  }).catch((error: unknown) => {
    // A redirect or an unreachable address: the next one may have it.
    if (error instanceof OAuthError || error instanceof OutboundBlockedError)
      return null;
    throw error;
  });
  if (!answer || answer.status !== 200) return null;
  try {
    return JSON.parse(answer.text);
  } catch {
    return null;
  }
}

const httpsUrl = z
  .string()
  .max(2_000)
  .refine((value) => {
    try {
      checkOutboundUrl(value);
      return true;
    } catch {
      return false;
    }
  });

const resourceSchema = z.object({
  resource: httpsUrl,
  authorization_servers: z.array(httpsUrl).min(1),
  scopes_supported: z.array(z.string()).optional().catch(undefined),
});

const serverSchema = z.object({
  issuer: httpsUrl,
  authorization_endpoint: httpsUrl,
  token_endpoint: httpsUrl,
  registration_endpoint: httpsUrl.nullish().catch(null),
  revocation_endpoint: httpsUrl.nullish().catch(null),
  client_id_metadata_document_supported: z.boolean().nullish().catch(null),
  authorization_response_iss_parameter_supported: z
    .boolean()
    .nullish()
    .catch(null),
  code_challenge_methods_supported: z.array(z.string()).nullish().catch(null),
  token_endpoint_auth_methods_supported: z
    .array(z.string())
    .nullish()
    .catch(null),
});

/** Whether a token for `resource` is meant for this server address. */
export function covers(resource: string, serverUrl: string) {
  const token = new URL(resource);
  const server = new URL(serverUrl);
  if (token.origin !== server.origin) return false;
  const slashed = (path: string) => (path.endsWith("/") ? path : `${path}/`);
  return slashed(server.pathname).startsWith(slashed(token.pathname));
}

/** Where a server's metadata may be, for a path after its host. */
function wellKnown(url: string, name: string, joined: "inserted" | "appended") {
  const { origin, pathname } = new URL(url);
  const path = pathname.replace(/\/+$/, "");
  return joined === "inserted"
    ? `${origin}/.well-known/${name}${path}`
    : `${origin}${path}/.well-known/${name}`;
}

/**
 * The same issuer. Compared as it is written, but for the slash of an
 * address without a path: Google's MCP servers name
 * "https://accounts.google.com/", its metadata says it without (seen
 * 2026-12-22). Both are the same origin, so nobody else can answer for it.
 */
function sameIssuer(asked: string, said: string) {
  if (asked === said) return true;
  const root = (value: string) =>
    new URL(value).pathname === "/" && !new URL(value).search
      ? new URL(value).origin
      : null;
  return root(asked) !== null && root(asked) === root(said);
}

async function protectedResource(serverUrl: string) {
  const answer = await request(serverUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: PROBE,
  });
  const challenge =
    answer.status === 401
      ? parseChallenge(answer.headers.get("www-authenticate"))
      : { resourceMetadata: null, scope: null };
  const { origin } = new URL(serverUrl);
  const places = challenge.resourceMetadata
    ? [challenge.resourceMetadata]
    : [
        wellKnown(serverUrl, "oauth-protected-resource", "inserted"),
        `${origin}/.well-known/oauth-protected-resource`,
      ];
  for (const place of new Set(places)) {
    const parsed = resourceSchema.safeParse(await document(place));
    // A document about another server would send its token to the wrong one.
    if (parsed.success && covers(parsed.data.resource, serverUrl))
      return { ...parsed.data, challengedScope: challenge.scope };
  }
  throw new OAuthError("not_offered");
}

async function authorizationServer(
  issuer: string,
): Promise<AuthorizationServer> {
  const hasPath = new URL(issuer).pathname.replace(/\/+$/, "") !== "";
  const places = [
    wellKnown(issuer, "oauth-authorization-server", "inserted"),
    wellKnown(issuer, "openid-configuration", "inserted"),
    ...(hasPath ? [wellKnown(issuer, "openid-configuration", "appended")] : []),
  ];
  for (const place of places) {
    const parsed = serverSchema.safeParse(await document(place));
    if (!parsed.success || !sameIssuer(issuer, parsed.data.issuer)) continue;
    const data = parsed.data;
    // Without this the code could be redeemed by whoever intercepts it.
    if (!data.code_challenge_methods_supported?.includes("S256"))
      throw new OAuthError("unsupported");
    return {
      issuer: data.issuer,
      authorizationEndpoint: data.authorization_endpoint,
      tokenEndpoint: data.token_endpoint,
      registrationEndpoint: data.registration_endpoint ?? null,
      revocationEndpoint: data.revocation_endpoint ?? null,
      metadataDocuments: data.client_id_metadata_document_supported === true,
      namesItself: data.authorization_response_iss_parameter_supported === true,
      // What RFC 8414 means by leaving it out.
      authMethods: data.token_endpoint_auth_methods_supported ?? [
        "client_secret_basic",
      ],
    };
  }
  throw new OAuthError("not_offered");
}

/** Everything needed to send a person to sign in to this MCP server. */
export async function findSignIn(serverUrl: string): Promise<SignInTarget> {
  const resource = await protectedResource(serverUrl);
  return {
    resource: resource.resource,
    scope:
      resource.challengedScope ??
      (resource.scopes_supported?.length
        ? resource.scopes_supported.join(" ")
        : null),
    server: await authorizationServer(resource.authorization_servers[0]!),
  };
}

const registrationSchema = z.object({
  client_id: z.string().min(1).max(2_000),
  client_secret: z.string().max(2_000).nullish(),
  token_endpoint_auth_method: z.string().nullish(),
});

/** How a client with a secret proves itself to this server. */
function secretMethod(server: AuthorizationServer): OAuthClient["authMethod"] {
  return server.authMethods.includes("client_secret_post")
    ? "client_secret_post"
    : "client_secret_basic";
}

/**
 * The client to sign in as, in the order the specification asks for: one
 * registered beforehand, the metadata document, registration on the spot.
 */
export async function clientFor(
  server: AuthorizationServer,
  own: {
    registered?: { id: string; secret: string | null } | null;
    /** Null where no one outside can read the document (a preview). */
    documentUrl: string | null;
    redirectUri: string;
  },
): Promise<OAuthClient> {
  if (own.registered)
    return {
      ...own.registered,
      authMethod: own.registered.secret ? secretMethod(server) : "none",
    };
  if (server.metadataDocuments && own.documentUrl)
    return { id: own.documentUrl, secret: null, authMethod: "none" };
  if (!server.registrationEndpoint) throw new OAuthError("client_required");
  const answer = await request(server.registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: "Osirus",
      redirect_uris: [own.redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      application_type: "web",
      token_endpoint_auth_method: server.authMethods.includes("none")
        ? "none"
        : secretMethod(server),
    }),
  });
  if (answer.status < 200 || answer.status >= 300)
    throw new OAuthError("client_required");
  const parsed = registrationSchema.safeParse(json(answer.text));
  if (!parsed.success) throw new OAuthError("invalid_response");
  const { client_id: id, client_secret: secret } = parsed.data;
  const said = parsed.data.token_endpoint_auth_method;
  return {
    id,
    secret: secret || null,
    authMethod: !secret
      ? "none"
      : said === "client_secret_post" || said === "client_secret_basic"
        ? said
        : secretMethod(server),
  };
}

function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** A value only this sign-in knows, and what of it the server is shown. */
export function newProof() {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: challengeOf(verifier) };
}

export function challengeOf(verifier: string) {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

/** The page the person signs in on. */
export function authorizationUrl(input: {
  target: SignInTarget;
  client: OAuthClient;
  redirectUri: string;
  state: string;
  challenge: string;
  /** What one service needs on top, such as Google's offline access. */
  extra?: Record<string, string>;
}) {
  const url = new URL(input.target.server.authorizationEndpoint);
  const parameters = {
    ...input.extra,
    response_type: "code",
    client_id: input.client.id,
    redirect_uri: input.redirectUri,
    code_challenge: input.challenge,
    code_challenge_method: "S256",
    state: input.state,
    resource: input.target.resource,
    ...(input.target.scope ? { scope: input.target.scope } : {}),
  };
  for (const [name, value] of Object.entries(parameters))
    url.searchParams.set(name, value);
  return url.toString();
}

/**
 * Whether the answer came from the server that was asked (RFC 9207). Before
 * anything in it is used, its error included: a second server could
 * otherwise be handed the first one's code.
 */
export function assertIssuer(
  asked: Pick<AuthorizationServer, "issuer" | "namesItself">,
  said: string | null,
) {
  if (said === null ? asked.namesItself : said !== asked.issuer)
    throw new OAuthError("issuer_mismatch");
}

const tokenSchema = z.object({
  access_token: z.string().min(1).max(20_000),
  // A proof-of-possession token is of no use as a bearer token.
  token_type: z
    .string()
    .regex(/^(?!dpop$|mac$)/i)
    .nullish(),
  expires_in: z.coerce.number().positive().nullish().catch(null),
  refresh_token: z.string().min(1).max(20_000).nullish(),
  scope: z.string().max(5_000).nullish().catch(null),
});

type TokenServer = Pick<
  AuthorizationServer,
  "tokenEndpoint" | "revocationEndpoint"
>;

/** A form post in which the client proves who it is. */
async function clientPost(
  url: string,
  client: OAuthClient,
  fields: Record<string, string>,
) {
  const form = new URLSearchParams(fields);
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
    accept: "application/json",
  };
  if (client.authMethod === "client_secret_basic") {
    const encoded = [client.id, client.secret ?? ""].map(encodeURIComponent);
    headers.authorization = `Basic ${Buffer.from(encoded.join(":")).toString("base64")}`;
  } else {
    form.set("client_id", client.id);
    if (client.authMethod === "client_secret_post" && client.secret)
      form.set("client_secret", client.secret);
  }
  return request(url, { method: "POST", headers, body: form.toString() });
}

async function tokens(
  server: TokenServer,
  client: OAuthClient,
  fields: Record<string, string>,
  now: number,
): Promise<OAuthTokens> {
  const answer = await clientPost(server.tokenEndpoint, client, fields);
  const body = json(answer.text);
  const error = (body as { error?: unknown } | null)?.error;
  // Some servers answer 200 with an error in the body.
  if (typeof error === "string" || answer.status >= 400) {
    if (error === "invalid_grant") throw new OAuthError("invalid_grant");
    throw new OAuthError(
      answer.status >= 500 || answer.status === 429
        ? "unreachable"
        : "rejected",
    );
  }
  const parsed = tokenSchema.safeParse(body);
  if (!parsed.success) throw new OAuthError("invalid_response");
  const { access_token, refresh_token, expires_in, scope } = parsed.data;
  return {
    accessToken: access_token,
    refreshToken: refresh_token ?? null,
    expiresAt: expires_in ? now + expires_in * 1000 : null,
    scope: scope ?? null,
  };
}

/** The person came back with a code: exchange it for tokens. */
export function redeemCode(input: {
  server: TokenServer;
  client: OAuthClient;
  code: string;
  verifier: string;
  redirectUri: string;
  resource: string;
  now?: number;
}) {
  return tokens(
    input.server,
    input.client,
    {
      grant_type: "authorization_code",
      code: input.code,
      code_verifier: input.verifier,
      redirect_uri: input.redirectUri,
      resource: input.resource,
    },
    input.now ?? Date.now(),
  );
}

/**
 * New tokens for a refresh token. A server may hand out a new refresh token
 * and end the old one with it; when it sends none, the old one stays.
 */
export async function refreshTokens(input: {
  server: TokenServer;
  client: OAuthClient;
  refreshToken: string;
  resource: string;
  now?: number;
}) {
  const fresh = await tokens(
    input.server,
    input.client,
    {
      grant_type: "refresh_token",
      refresh_token: input.refreshToken,
      resource: input.resource,
    },
    input.now ?? Date.now(),
  );
  return { ...fresh, refreshToken: fresh.refreshToken ?? input.refreshToken };
}

/**
 * End the access at the service (RFC 7009): the refresh token first, which
 * at most servers takes the access tokens with it. True when the service
 * confirmed; without a revocation endpoint there is nothing to ask.
 */
export async function revokeTokens(input: {
  server: TokenServer;
  client: OAuthClient;
  tokens: Pick<OAuthTokens, "accessToken" | "refreshToken">;
}) {
  const endpoint = input.server.revocationEndpoint;
  if (!endpoint) return false;
  let confirmed = true;
  for (const [hint, token] of [
    ["refresh_token", input.tokens.refreshToken],
    ["access_token", input.tokens.accessToken],
  ] as const) {
    if (!token) continue;
    const answer = await clientPost(endpoint, input.client, {
      token,
      token_type_hint: hint,
    }).catch(() => null);
    if (!answer || answer.status >= 300) confirmed = false;
  }
  return confirmed;
}
