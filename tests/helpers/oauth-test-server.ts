import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

// A small authorization server for the sign-in tests: it checks what a real
// one checks (the code belongs to this client, this redirect address, this
// resource and this PKCE verifier; a refresh token counts once) and records
// what it was asked. It listens on loopback only and answers for the public
// test name login.signin.example (see mcp-sign-in.test.ts).

export const ISSUER = "https://login.signin.example/tenant";
export const RESOURCE = "https://mcp.signin.example/mcp";

type Grant = {
  clientId: string;
  redirectUri: string;
  resource: string;
  challenge: string;
};

export type TestOauthServer = {
  port: number;
  /** Merged over the authorization server's metadata; undefined removes. */
  metadata: Record<string, unknown>;
  /** The protected resource metadata, as the MCP server would publish it. */
  resource: Record<string, unknown>;
  expiresIn: number | undefined;
  /** Answer refreshes with this instead: an OAuth error or a status. */
  failRefresh: "invalid_grant" | 503 | null;
  /** The revocation endpoint is down. */
  revocationDown: boolean;
  /** Bearer tokens that count right now. */
  valid: Set<string>;
  /** Every form or document sent to it, by path. */
  posts: Array<{ path: string; body: Record<string, string> }>;
  sent: (path: string) => Array<Record<string, string>>;
  /** The person on the sign-in page says yes; where they are sent back to. */
  approve: (authorizeUrl: string) => URL;
  reset: () => void;
  close: () => Promise<void>;
};

const token = (kind: string) =>
  `${kind}_${randomBytes(24).toString("base64url")}`;

export async function startTestOauthServer(): Promise<TestOauthServer> {
  const codes = new Map<string, Grant>();
  const refreshTokens = new Map<string, Omit<Grant, "challenge">>();
  const fresh = () => ({
    metadata: {} as Record<string, unknown>,
    resource: {
      resource: RESOURCE,
      authorization_servers: [ISSUER],
      scopes_supported: ["read", "write"],
    } as Record<string, unknown>,
    expiresIn: 3600 as number | undefined,
    failRefresh: null as TestOauthServer["failRefresh"],
    revocationDown: false,
  });
  const state = {
    ...fresh(),
    valid: new Set<string>(),
    posts: [] as TestOauthServer["posts"],
  };

  const issue = (grant: Omit<Grant, "challenge">) => {
    const access = token("access");
    const refresh = token("refresh");
    state.valid.add(access);
    refreshTokens.set(refresh, grant);
    return {
      access_token: access,
      token_type: "Bearer",
      refresh_token: refresh,
      ...(state.expiresIn ? { expires_in: state.expiresIn } : {}),
    };
  };

  /** A token request: the tokens, or the OAuth error it deserves. */
  const redeem = (form: Record<string, string>) => {
    if (form.grant_type === "authorization_code") {
      const grant = codes.get(form.code ?? "");
      codes.delete(form.code ?? "");
      const verifier = createHash("sha256")
        .update(form.code_verifier ?? "")
        .digest("base64url");
      const holds =
        grant &&
        grant.challenge === verifier &&
        grant.clientId === form.client_id &&
        grant.redirectUri === form.redirect_uri &&
        grant.resource === form.resource;
      return holds ? issue(grant) : "invalid_grant";
    }
    if (state.failRefresh) return state.failRefresh;
    const grant = refreshTokens.get(form.refresh_token ?? "");
    refreshTokens.delete(form.refresh_token ?? "");
    return grant &&
      grant.clientId === form.client_id &&
      grant.resource === form.resource
      ? issue(grant)
      : "invalid_grant";
  };

  const server: Server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const path = request.url ?? "/";
    const json = (status: number, body: unknown) =>
      response
        .writeHead(status, { "content-type": "application/json" })
        .end(JSON.stringify(body));
    if (request.method === "GET") {
      if (path === "/.well-known/oauth-protected-resource/mcp")
        return json(200, state.resource);
      if (path === "/.well-known/oauth-authorization-server/tenant")
        return json(200, {
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          registration_endpoint: `${ISSUER}/register`,
          revocation_endpoint: `${ISSUER}/revoke`,
          client_id_metadata_document_supported: true,
          authorization_response_iss_parameter_supported: true,
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
          ...state.metadata,
        });
      return json(404, {});
    }
    const body = raw.startsWith("{")
      ? (JSON.parse(raw) as Record<string, string>)
      : Object.fromEntries(new URLSearchParams(raw));
    state.posts.push({ path: path.replace("/tenant", ""), body });
    switch (path) {
      case "/tenant/register":
        return json(201, { client_id: token("client") });
      case "/tenant/token": {
        const answer = redeem(body);
        if (typeof answer === "number") return json(answer, {});
        if (typeof answer === "string") return json(400, { error: answer });
        return json(200, answer);
      }
      case "/tenant/revoke":
        if (state.revocationDown) return json(503, {});
        state.valid.delete(body.token ?? "");
        refreshTokens.delete(body.token ?? "");
        return json(200, {});
      default:
        return json(404, {});
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  return Object.assign(state, {
    port: (server.address() as AddressInfo).port,
    sent: (path: string) =>
      state.posts.filter((post) => post.path === path).map((post) => post.body),
    approve: (authorizeUrl: string) => {
      const asked = new URL(authorizeUrl).searchParams;
      const code = token("code");
      codes.set(code, {
        clientId: asked.get("client_id")!,
        redirectUri: asked.get("redirect_uri")!,
        resource: asked.get("resource")!,
        challenge: asked.get("code_challenge")!,
      });
      const back = new URL(asked.get("redirect_uri")!);
      back.searchParams.set("code", code);
      back.searchParams.set("state", asked.get("state")!);
      back.searchParams.set("iss", ISSUER);
      return back;
    },
    reset: () => {
      Object.assign(state, fresh());
      state.posts.length = 0;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  });
}
