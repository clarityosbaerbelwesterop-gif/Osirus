import { beforeEach, describe, expect, it, vi } from "vitest";

// The sign-in protocol on its own: where metadata is looked for and in what
// order, what a challenge says, how a client with a secret proves itself.
// The whole flow is in mcp-sign-in.test.ts.

const network = vi.hoisted(() => ({
  pages: {} as Record<string, { status?: number; body?: unknown }>,
  asked: [] as Array<{
    url: string;
    headers: Record<string, string>;
    body: string | undefined;
  }>,
  challenge: null as string | null,
}));

vi.mock("../src/lib/security/outbound", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/security/outbound")>()),
  outboundFetch: async (
    url: string,
    init: { headers?: Record<string, string>; body?: string } = {},
  ) => {
    network.asked.push({ url, headers: init.headers ?? {}, body: init.body });
    const page = network.pages[url];
    return {
      status: page ? (page.status ?? 200) : 404,
      headers: new Headers(
        page?.status === 401 && network.challenge
          ? { "www-authenticate": network.challenge }
          : {},
      ),
      text: JSON.stringify(page?.body ?? {}),
    };
  },
}));

const {
  challengeOf,
  clientFor,
  covers,
  findSignIn,
  parseChallenge,
  redeemCode,
} = await import("../src/lib/connectors/oauth-client");

const SERVER = "https://mcp.example.com/v1/mcp";
const login = (issuer: string, more: Record<string, unknown> = {}) => ({
  body: {
    issuer,
    authorization_endpoint: "https://login.example.com/authorize",
    token_endpoint: "https://login.example.com/token",
    code_challenge_methods_supported: ["S256"],
    ...more,
  },
});
const resource = (issuer: string, more: Record<string, unknown> = {}) => ({
  body: { resource: SERVER, authorization_servers: [issuer], ...more },
});
const asked = () => network.asked.map((entry) => entry.url);

beforeEach(() => {
  network.pages = { [SERVER]: { status: 401 } };
  network.asked = [];
  network.challenge = null;
});

describe("the challenge of a 401", () => {
  it.each([
    [
      'Bearer error="invalid_token", resource_metadata="https://a.example/x", scope="a b"',
      { resourceMetadata: "https://a.example/x", scope: "a b" },
    ],
    [
      "Basic realm=x, bearer resource_metadata=https://a.example/x",
      { resourceMetadata: "https://a.example/x", scope: null },
    ],
    ["Basic realm=x", { resourceMetadata: null, scope: null }],
    [null, { resourceMetadata: null, scope: null }],
  ])("%s", (header, expected) => {
    expect(parseChallenge(header)).toEqual(expected);
  });
});

describe("finding the sign-in", () => {
  it("follows the address in the challenge and asks for its scope", async () => {
    // Arrange
    network.challenge =
      'Bearer resource_metadata="https://mcp.example.com/meta", scope="notes"';
    network.pages["https://mcp.example.com/meta"] = resource(
      "https://login.example.com",
      { scopes_supported: ["notes", "admin"] },
    );
    network.pages[
      "https://login.example.com/.well-known/oauth-authorization-server"
    ] = login("https://login.example.com");

    // Act
    const target = await findSignIn(SERVER);

    // Assert
    expect(target).toMatchObject({ resource: SERVER, scope: "notes" });
    expect(asked()).toEqual([
      SERVER,
      "https://mcp.example.com/meta",
      "https://login.example.com/.well-known/oauth-authorization-server",
    ]);
  });

  it("looks in the usual places when the challenge names none", async () => {
    // Arrange: the metadata only at the root, the login only as OpenID.
    network.pages[
      "https://mcp.example.com/.well-known/oauth-protected-resource"
    ] = resource("https://login.example.com/team", {
      scopes_supported: ["read", "write"],
    });
    network.pages[
      "https://login.example.com/team/.well-known/openid-configuration"
    ] = login("https://login.example.com/team");

    // Act
    const target = await findSignIn(SERVER);

    // Assert
    expect(target.scope).toBe("read write");
    expect(asked()).toEqual([
      SERVER,
      "https://mcp.example.com/.well-known/oauth-protected-resource/v1/mcp",
      "https://mcp.example.com/.well-known/oauth-protected-resource",
      "https://login.example.com/.well-known/oauth-authorization-server/team",
      "https://login.example.com/.well-known/openid-configuration/team",
      "https://login.example.com/team/.well-known/openid-configuration",
    ]);
  });

  it("takes an issuer with and without its last slash as the same host", async () => {
    network.pages[
      "https://mcp.example.com/.well-known/oauth-protected-resource"
    ] = resource("https://login.example.com/");
    network.pages[
      "https://login.example.com/.well-known/oauth-authorization-server"
    ] = login("https://login.example.com");

    const target = await findSignIn(SERVER);

    // As the server writes it: the answer is compared with this.
    expect(target.server.issuer).toBe("https://login.example.com");
  });

  it.each([
    ["https://mcp.example.com", true],
    ["https://mcp.example.com/v1", true],
    ["https://mcp.example.com/v1/mcp/", true],
    ["https://mcp.example.com/v1/mc", false],
    ["https://mcp.example.com/v2", false],
    ["https://mcp.example.com.evil.example/v1/mcp", false],
  ])("a token for %s covers the server: %s", (token, expected) => {
    expect(covers(token, SERVER)).toBe(expected);
  });
});

describe("the client", () => {
  it("proves the challenge as RFC 7636 computes it", () => {
    // Appendix B of the RFC.
    expect(challengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  it.each([
    [["client_secret_post", "client_secret_basic"], "client_secret_post"],
    [["client_secret_basic"], "client_secret_basic"],
  ])(
    "sends its secret the way the server takes it: %s",
    async (methods, used) => {
      // Arrange
      const server = {
        issuer: "https://login.example.com",
        authorizationEndpoint: "https://login.example.com/authorize",
        tokenEndpoint: "https://login.example.com/token",
        registrationEndpoint: null,
        revocationEndpoint: null,
        metadataDocuments: true,
        namesItself: false,
        authMethods: methods,
      };
      network.pages["https://login.example.com/token"] = {
        body: { access_token: "a", token_type: "Bearer" },
      };

      // Act
      const client = await clientFor(server, {
        registered: { id: "app", secret: "s3:cret" },
        documentUrl: "https://osirus-ai.com/client",
        redirectUri: "https://osirus-ai.com/back",
      });
      await redeemCode({
        server,
        client,
        code: "c",
        verifier: "v",
        redirectUri: "https://osirus-ai.com/back",
        resource: SERVER,
      });

      // Assert: in one place, never in both.
      expect(client.authMethod).toBe(used);
      const [sent] = network.asked;
      const inBody = new URLSearchParams(sent!.body).get("client_secret");
      const basic = `Basic ${Buffer.from("app:s3%3Acret").toString("base64")}`;
      expect({ inBody, header: sent!.headers.authorization }).toEqual(
        used === "client_secret_post"
          ? { inBody: "s3:cret", header: undefined }
          : { inBody: null, header: basic },
      );
    },
  );
});
