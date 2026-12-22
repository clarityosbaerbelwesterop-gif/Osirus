import { randomBytes } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { ProductIdentity } from "../src/lib/auth/bootstrap";
import {
  startTestMcpServer,
  type TestMcpServer,
} from "./helpers/mcp-test-server";
import {
  ISSUER,
  startTestOauthServer,
  type TestOauthServer,
} from "./helpers/oauth-test-server";
import { createTestDatabase, type TestDatabase } from "./helpers/pglite";

// Connecting a service by signing in to it, end to end: a local
// authorization server and a local MCP server, Postgres with every migration
// and row-level security, and everything between them real. The outbound
// guard still checks each address; only the last hop to the two public test
// names is rerouted to loopback.

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  ports: {} as Record<string, number>,
}));

vi.mock("server-only", () => ({}));
vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));
vi.mock("../src/lib/security/outbound", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../src/lib/security/outbound")>();
  return {
    ...real,
    outboundFetch: async (raw: string, init: RequestInit = {}) => {
      const url = real.checkOutboundUrl(raw);
      // The MCP server's metadata sits on its own host, next to it.
      const port = url.pathname.startsWith("/.well-known/")
        ? holder.ports["login.signin.example"]
        : holder.ports[url.hostname];
      if (!port) throw new Error("unknown test host");
      const response = await fetch(
        `http://127.0.0.1:${port}${url.pathname}${url.search}`,
        { ...init, redirect: "manual" },
      );
      return {
        status: response.status,
        headers: response.headers,
        text: await response.text(),
      };
    },
  };
});

process.env.OSIRUS_CONNECTOR_KEY = randomBytes(32).toString("hex");
const { env } = await import("../src/lib/env");
env.OSIRUS_CONNECTOR_KEY = process.env.OSIRUS_CONNECTOR_KEY;

const store = await import("../src/lib/connectors/mcp-store");
const { startSignIn, finishSignIn } =
  await import("../src/lib/connectors/sign-in");
const { endAllAccess } = await import("../src/lib/connectors/oauth-tokens");
const { TILES, tileReady } = await import("../src/lib/connectors/tiles");
const { loadConnections, serviceTiles } =
  await import("../src/lib/product/connections");
const { RuntimeRepository } = await import("../src/lib/runtime/repository");

const PUBLIC = "https://osirus-ai.com";
const PREVIEW = "https://preview.example";
const SERVICE = { name: "Notizen", url: "https://mcp.signin.example/mcp" };
const ECHO = {
  name: "echo",
  description: "Echo the given text back.",
  inputSchema: { type: "object", properties: { text: { type: "string" } } },
};

let db: TestDatabase;
let mcp: TestMcpServer;
let login: TestOauthServer;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
  mcp = await startTestMcpServer("unused");
  login = await startTestOauthServer();
  holder.ports = {
    "mcp.signin.example": mcp.port,
    "login.signin.example": login.port,
  };
}, 120_000);
afterAll(async () => {
  await mcp?.close();
  await login?.close();
  await db?.close();
});
beforeEach(() => {
  login.reset();
  mcp.accepts = (bearer) => login.valid.has(bearer);
  mcp.challenge =
    'Bearer resource_metadata="https://mcp.signin.example/.well-known/oauth-protected-resource/mcp", scope="notes.read notes.write"';
  mcp.tools = [ECHO];
  mcp.requests.length = 0;
});

const person = (label: string) => db.seedTenant(label);

/** Another member of the same workspace. */
async function member(of: ProductIdentity, label: string) {
  const own = await person(label);
  await db.raw(
    `insert into osirus.organization_memberships (organization_id, user_id, role)
     values ($1, $2, 'member')`,
    [of.organizationId, own.userId],
  );
  await db.raw(
    `insert into osirus.workspace_memberships
       (workspace_id, organization_id, user_id, role)
     values ($1, $2, $3, 'editor')`,
    [of.workspaceId, of.organizationId, own.userId],
  );
  return { ...of, userId: own.userId };
}

const answerOf = (back: URL) => ({
  state: back.searchParams.get("state"),
  code: back.searchParams.get("code"),
  error: back.searchParams.get("error"),
  iss: back.searchParams.get("iss"),
});

async function connect(who: ProductIdentity, origin = PUBLIC) {
  const back = login.approve(await startSignIn(who, SERVICE, origin));
  return finishSignIn(who, answerOf(back));
}

/** Connected, with the echo tool reviewed and on. */
async function connectAndEnable(who: ProductIdentity) {
  const { serverId } = await connect(who);
  const [server] = await store.listMcpServers(who);
  const { id, seen } = server!.tools[0]!;
  await store.reviewMcpTools(who, serverId, [{ id, use: "asks", seen }]);
  return serverId;
}

async function callEcho(who: ProductIdentity, text = "hallo") {
  const [tool] = await store.mcpToolsForWorkspace(who);
  return tool!.run({ text }, {
    organizationId: who.organizationId,
    workspaceId: who.workspaceId,
    signal: AbortSignal.timeout(5_000),
  } as Parameters<NonNullable<typeof tool>["run"]>[1]);
}

const ECHOED = { content: [{ type: "text", text: "echo:hallo" }] };

const expireAccess = (serverId: string) =>
  db.raw(
    `update osirus.mcp_oauth_connections
        set expires_at = now() + interval '10 seconds' where server_id = $1`,
    [serverId],
  );

const refreshes = () =>
  login.sent("/token").filter((form) => form.grant_type === "refresh_token");

describe("signing in to a service", () => {
  it("ends with a personal connection that answered a live call", async () => {
    // Arrange
    const anna = await person("anna");

    // Act
    const url = new URL(await startSignIn(anna, SERVICE, PUBLIC));
    const back = login.approve(url.toString());
    const connected = await finishSignIn(anna, answerOf(back));

    // Assert
    expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: "code",
      client_id: `${PUBLIC}/api/mcp/oauth/client`,
      redirect_uri: `${PUBLIC}/api/mcp/oauth/callback`,
      code_challenge_method: "S256",
      resource: SERVICE.url,
      scope: "notes.read notes.write",
    });
    expect(connected).toMatchObject({ name: "Notizen", works: true });
    expect(login.sent("/token")).toEqual([
      expect.objectContaining({
        grant_type: "authorization_code",
        resource: SERVICE.url,
      }),
    ]);
    expect(await store.listMcpServers(anna)).toEqual([
      expect.objectContaining({
        id: connected.serverId,
        personal: true,
        signIn: "active",
        status: "healthy",
        toolCount: 1,
        // Nothing is on before the person reviewed it.
        enabledToolCount: 0,
      }),
    ]);
  });

  it("keeps the tokens out of the page and unreadable in the database", async () => {
    // Arrange
    const anna = await person("anna");
    await connect(anna);

    // Act
    const page = JSON.stringify(await loadConnections(anna));
    const [stored] = await db.raw<{ row: string }>(
      `select (to_jsonb(c)::text || to_jsonb(s)::text) as row
         from osirus.mcp_oauth_connections c
         join osirus.mcp_servers s on s.id = c.server_id
        where s.owner_user_id = $1`,
      [anna.userId],
    );

    // Assert
    expect(login.valid.size).toBeGreaterThan(0);
    expect(page).toContain('"signIn":"active"');
    for (const text of [page, stored!.row])
      expect(text).not.toMatch(/access_|refresh_[A-Za-z0-9_-]{20}/);
  });

  it("registers on the spot where nobody can read the public document", async () => {
    const anna = await person("anna");

    const connected = await connect(anna, PREVIEW);

    expect(connected.works).toBe(true);
    expect(login.sent("/register")).toEqual([
      expect.objectContaining({
        client_name: "Osirus",
        redirect_uris: [`${PREVIEW}/api/mcp/oauth/callback`],
        application_type: "web",
      }),
    ]);
  });

  it("signs in again without a second connection or a lost review", async () => {
    // Arrange
    const anna = await person("anna");
    const serverId = await connectAndEnable(anna);

    // Act
    const again = await connect(anna);
    const back = login.approve(await startSignIn(anna, { serverId }, PUBLIC));
    const byServer = await finishSignIn(anna, answerOf(back));

    // Assert
    expect([again.serverId, byServer.serverId]).toEqual([serverId, serverId]);
    expect(await store.listMcpServers(anna)).toEqual([
      expect.objectContaining({ id: serverId, enabledToolCount: 1 }),
    ]);
  });
});

describe("the same service", () => {
  it("is known again however its address is written", async () => {
    // Arrange
    const anna = await person("anna");
    const { serverId } = await connect(anna);

    // Act
    const back = login.approve(
      await startSignIn(
        anna,
        { name: "Notizen", url: "https://MCP.signin.example:443/mcp" },
        PUBLIC,
      ),
    );
    const again = await finishSignIn(anna, answerOf(back));

    // Assert
    expect(again.serverId).toBe(serverId);
  });

  it("keeps a personal sign-in off a connection everyone uses", async () => {
    const anna = await person("anna");
    const shared = await store.addMcpServer(anna, SERVICE);

    await expect(
      startSignIn(anna, { serverId: shared }, PUBLIC),
    ).rejects.toMatchObject({ code: "not_offered" });
  });
});

describe("an answer that is not the one asked for", () => {
  it("is refused with a wrong state, and no code is redeemed", async () => {
    const anna = await person("anna");
    const back = login.approve(await startSignIn(anna, SERVICE, PUBLIC));

    await expect(
      finishSignIn(anna, { ...answerOf(back), state: "guessed" }),
    ).rejects.toMatchObject({ code: "invalid_grant" });

    expect(login.sent("/token")).toEqual([]);
    expect(await store.listMcpServers(anna)).toEqual([]);
  });

  it("is refused from another person, and still counts for the right one", async () => {
    // Arrange
    const anna = await person("anna");
    const ben = await member(anna, "ben");
    const back = login.approve(await startSignIn(anna, SERVICE, PUBLIC));

    // Act
    const others = finishSignIn(ben, answerOf(back));

    // Assert
    await expect(others).rejects.toMatchObject({ code: "invalid_grant" });
    expect((await finishSignIn(anna, answerOf(back))).works).toBe(true);
  });

  it("is refused a second time", async () => {
    const anna = await person("anna");
    const back = login.approve(await startSignIn(anna, SERVICE, PUBLIC));
    await finishSignIn(anna, answerOf(back));

    await expect(finishSignIn(anna, answerOf(back))).rejects.toMatchObject({
      code: "invalid_grant",
    });
  });

  it("is refused after ten minutes", async () => {
    const anna = await person("anna");
    const back = login.approve(await startSignIn(anna, SERVICE, PUBLIC));
    await db.raw(
      `update osirus.mcp_oauth_flows
          set expires_at = expires_at - interval '10 minutes'
        where user_id = $1`,
      [anna.userId],
    );

    await expect(finishSignIn(anna, answerOf(back))).rejects.toMatchObject({
      code: "invalid_grant",
    });
  });

  it.each([
    ["another server", "https://evil.example"],
    ["a server that forgot to say so", null],
  ])("is refused from %s before the code leaves", async (_, iss) => {
    const anna = await person("anna");
    const back = login.approve(await startSignIn(anna, SERVICE, PUBLIC));

    await expect(
      finishSignIn(anna, { ...answerOf(back), iss }),
    ).rejects.toMatchObject({ code: "issuer_mismatch" });

    expect(login.sent("/token")).toEqual([]);
  });

  it("leaves nothing behind when the person says no", async () => {
    const anna = await person("anna");
    const back = login.approve(await startSignIn(anna, SERVICE, PUBLIC));

    await expect(
      finishSignIn(anna, {
        ...answerOf(back),
        code: null,
        error: "access_denied",
      }),
    ).rejects.toMatchObject({ code: "denied" });

    expect(await store.listMcpServers(anna)).toEqual([]);
  });
});

describe("a service that cannot be signed in to safely", () => {
  it.each([
    [
      "without PKCE",
      () => (login.metadata = { code_challenge_methods_supported: undefined }),
      "unsupported",
    ],
    [
      "whose metadata is about another issuer",
      () => (login.metadata = { issuer: "https://evil.example" }),
      "not_offered",
    ],
    [
      "that names an address inside our network",
      () => (login.resource.authorization_servers = ["https://127.0.0.1"]),
      "not_offered",
    ],
    [
      "that wants a token for another server",
      () => (login.resource.resource = "https://other.example/mcp"),
      "not_offered",
    ],
    [
      "that only knows clients registered before",
      () =>
        (login.metadata = {
          client_id_metadata_document_supported: false,
          registration_endpoint: undefined,
        }),
      "client_required",
    ],
  ])("is refused: %s", async (_, change, code) => {
    const anna = await person("anna");
    change();

    await expect(startSignIn(anna, SERVICE, PUBLIC)).rejects.toMatchObject({
      code,
    });
  });
});

describe("a connection in use", () => {
  it("renews the access before it runs out, with the new refresh token next", async () => {
    // Arrange
    const anna = await person("anna");
    const serverId = await connectAndEnable(anna);

    // Act
    await expireAccess(serverId);
    const first = await callEcho(anna);
    await expireAccess(serverId);
    const second = await callEcho(anna);

    // Assert
    expect([first, second]).toEqual([ECHOED, ECHOED]);
    expect(refreshes().map((form) => form.resource)).toEqual([
      SERVICE.url,
      SERVICE.url,
    ]);
    const [used, next] = refreshes().map((form) => form.refresh_token);
    expect(next).not.toBe(used);
    // Every call went out with a token that counted.
    expect(mcp.calls().every((call) => call.authorized)).toBe(true);
  });

  it("renews with the app's secret of today, not of the day it was connected", async () => {
    // Arrange: connected as an app of ours, whose secret was replaced since.
    const anna = await person("anna");
    vi.stubEnv(
      "OSIRUS_OAUTH_SLACK_CLIENT_ID",
      `${PUBLIC}/api/mcp/oauth/client`,
    );
    vi.stubEnv("OSIRUS_OAUTH_SLACK_CLIENT_SECRET", "before");
    const serverId = await connectAndEnable(anna);
    await db.raw(
      `update osirus.mcp_oauth_connections
          set details = details || '{"authMethod":"client_secret_post"}'
        where server_id = $1`,
      [serverId],
    );
    await expireAccess(serverId);

    // Act
    vi.stubEnv("OSIRUS_OAUTH_SLACK_CLIENT_SECRET", "after");
    const result = await callEcho(anna);
    vi.unstubAllEnvs();

    // Assert
    expect(result).toEqual(ECHOED);
    expect(refreshes().map((form) => form.client_secret)).toEqual(["after"]);
  });

  it("renews once when the service stops taking the token early", async () => {
    const anna = await person("anna");
    await connectAndEnable(anna);
    login.valid.clear();

    const result = await callEcho(anna);

    expect(result).toEqual(ECHOED);
    expect(refreshes()).toHaveLength(1);
  });

  it("renews once for calls at the same time", async () => {
    const anna = await person("anna");
    const serverId = await connectAndEnable(anna);
    await expireAccess(serverId);

    const results = await Promise.all([
      callEcho(anna),
      callEcho(anna),
      callEcho(anna),
    ]);

    expect(results).toEqual([ECHOED, ECHOED, ECHOED]);
    expect(refreshes()).toHaveLength(1);
  });

  it("asks the person to sign in again when the renewal is refused", async () => {
    // Arrange
    const anna = await person("anna");
    const serverId = await connectAndEnable(anna);
    await expireAccess(serverId);
    login.failRefresh = "invalid_grant";

    // Act
    const first = callEcho(anna);
    await expect(first).rejects.toMatchObject({ code: "invalid_grant" });
    await expect(callEcho(anna)).rejects.toMatchObject({
      code: "invalid_grant",
    });

    // Assert: told once, and the dead token is not tried again.
    expect(refreshes()).toHaveLength(1);
    const told = await db.raw<{ kind: string; title: string }>(
      `select kind, title from osirus.notifications where user_id = $1`,
      [anna.userId],
    );
    expect(told).toEqual([
      { kind: "connector_expired", title: "Notizen: Anmeldung abgelaufen" },
    ]);
    expect(await store.listMcpServers(anna)).toEqual([
      expect.objectContaining({ id: serverId, signIn: "expired" }),
    ]);
  });

  it("does not give up over an outage", async () => {
    // Arrange
    const anna = await person("anna");
    const serverId = await connectAndEnable(anna);
    await expireAccess(serverId);
    login.failRefresh = 503;
    await expect(callEcho(anna)).rejects.toMatchObject({
      code: "unreachable",
    });

    // Act
    login.failRefresh = null;
    const later = await callEcho(anna);

    // Assert
    expect(later).toEqual(ECHOED);
  });
});

describe("ending a connection", () => {
  it("ends the access at the service as well", async () => {
    const anna = await person("anna");
    login.valid.clear();
    const { serverId } = await connect(anna);
    expect(login.valid.size).toBe(1);

    const removed = await store.removeMcpServer(anna, serverId);

    expect(removed).toBe(true);
    expect(login.sent("/revoke").map((form) => form.token_type_hint)).toEqual([
      "refresh_token",
      "access_token",
    ]);
    expect(login.valid.size).toBe(0);
    expect(
      await db.raw(
        "select 1 from osirus.mcp_oauth_connections where server_id = $1",
        [serverId],
      ),
    ).toEqual([]);
  });

  it("works while the service is down", async () => {
    const anna = await person("anna");
    const { serverId } = await connect(anna);
    login.revocationDown = true;

    expect(await store.removeMcpServer(anna, serverId)).toBe(true);
    expect(await store.listMcpServers(anna)).toEqual([]);
  });

  it("happens for all of them when the account goes", async () => {
    const anna = await person("anna");
    login.valid.clear();
    await connect(anna);

    await endAllAccess(anna.userId);

    expect(login.valid.size).toBe(0);
  });
});

describe("a personal connection", () => {
  it("does not exist for anyone else in the workspace", async () => {
    // Arrange
    const anna = await person("anna");
    const ben = await member(anna, "ben");
    const serverId = await connectAndEnable(anna);

    // Act
    const seen = await store.listMcpServers(ben);
    const tools = await store.mcpToolsForWorkspace(ben);
    const checked = await store.checkMcpServer(ben, serverId);
    const removed = await store.removeMcpServer(ben, serverId);
    const signIn = startSignIn(ben, { serverId }, PUBLIC);

    // Assert
    expect({ seen, tools, checked, removed }).toEqual({
      seen: [],
      tools: [],
      checked: null,
      removed: false,
    });
    await expect(signIn).rejects.toMatchObject({ code: "not_offered" });
    expect(login.sent("/revoke")).toEqual([]);
    // Nor behind the queries: row-level security says the same.
    for (const table of [
      "mcp_servers",
      "mcp_server_tools",
      "mcp_oauth_connections",
    ])
      expect(
        await db.queryAs(ben.userId, `select 1 from osirus.${table}`),
      ).toEqual([]);
    expect(await callEcho(anna)).toEqual(ECHOED);
  });

  it("may carry the name another person gave theirs", async () => {
    const anna = await person("anna");
    const ben = await member(anna, "ben");

    await connect(anna);
    await connect(ben);

    for (const who of [anna, ben])
      expect(await store.listMcpServers(who)).toEqual([
        expect.objectContaining({ name: "Notizen", personal: true }),
      ]);
  });

  it("acts only after its own person approved", async () => {
    // Arrange
    const anna = await person("anna");
    const ben = await member(anna, "ben");
    await connectAndEnable(anna);
    const [tool] = await store.mcpToolsForWorkspace(anna);
    const { runId, stageId } = await db.seedRun(anna);
    const approvalId = await new RuntimeRepository(anna.userId).createApproval({
      organizationId: anna.organizationId,
      workspaceId: anna.workspaceId,
      runId,
      stageId,
      action: `tool:${tool!.id}`,
      risk: "high",
      request: {},
    });
    const decide = (who: ProductIdentity) =>
      new RuntimeRepository(who.userId).resolveApproval({
        approvalId,
        runId,
        decision: "approved",
      });

    // Act
    const others = await decide(ben);
    const own = await decide(anna);

    // Assert
    expect(others).toBeNull();
    expect(own).toMatchObject({ id: approvalId });
  });
});

describe("the tiles", () => {
  it("cannot be tapped without the app the service asks for", async () => {
    // Arrange
    const anna = await person("anna");
    const slack = TILES.find((tile) => tile.id === "slack")!;

    // Act
    const start = startSignIn(anna, { tile: "slack" }, PUBLIC);

    // Assert
    await expect(start).rejects.toMatchObject({ code: "client_required" });
    expect(tileReady(slack, {})).toBe(false);
    expect(tileReady(slack, { OSIRUS_OAUTH_SLACK_CLIENT_ID: "id" })).toBe(
      false,
    );
    expect(
      tileReady(slack, {
        OSIRUS_OAUTH_SLACK_CLIENT_ID: "id",
        OSIRUS_OAUTH_SLACK_CLIENT_SECRET: "secret",
      }),
    ).toBe(true);
  });

  it("show what is ready first, and to each person their own connection", async () => {
    // Arrange
    const anna = await person("anna");
    const ben = await member(anna, "ben");
    const linear = TILES.find((tile) => tile.id === "linear")!;
    const serverId = await store.addMcpServer(anna, {
      name: linear.name,
      url: linear.url,
      personal: true,
    });

    // Act
    const hers = serviceTiles(await store.listMcpServers(anna), true);
    const his = serviceTiles(await store.listMcpServers(ben), true);
    const unusable = serviceTiles([], false);

    // Assert
    expect(hers.filter((tile) => tile.ready).map((tile) => tile.id)).toEqual(
      hers.slice(0, 3).map((tile) => tile.id),
    );
    expect(hers.find((tile) => tile.id === "linear")!.serverId).toBe(serverId);
    expect(his.find((tile) => tile.id === "linear")!.serverId).toBeNull();
    expect(unusable.some((tile) => tile.ready)).toBe(false);
  });

  it("carry nothing but what they show", () => {
    vi.stubEnv("OSIRUS_OAUTH_SLACK_CLIENT_ID", "slack-app-id");
    vi.stubEnv("OSIRUS_OAUTH_SLACK_CLIENT_SECRET", "slack-app-secret");

    const tiles = serviceTiles([], true);
    vi.unstubAllEnvs();

    expect(tiles.find((tile) => tile.id === "slack")).toEqual({
      id: "slack",
      name: "Slack",
      description: "Nachrichten suchen, lesen und senden",
      ready: true,
      serverId: null,
    });
    expect(JSON.stringify(tiles)).not.toContain("slack-app");
  });

  it("each lead to an https address of their own", () => {
    const addresses = TILES.map((tile) => tile.url);

    expect(new Set(addresses).size).toBe(TILES.length);
    for (const address of addresses) expect(address).toMatch(/^https:\/\//);
  });
});
