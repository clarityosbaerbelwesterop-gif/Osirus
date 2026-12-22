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
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";
import {
  startTestMcpServer,
  type TestMcpServer,
} from "./helpers/mcp-test-server";
import type { McpToolUse } from "../src/lib/connectors/mcp-types";

// "Only reads" (package 1): a person may confirm that one allowed MCP tool
// only reads, so a bot calls it on its own while it works. The server's own
// annotation is a suggestion and never enough. The confirmation ends with
// the review: switched off, changed, or a server that now says it writes.
// Same harness as mcp-certification.test.ts: a real MCP server on loopback,
// the product's client and store, Postgres with every migration and RLS.

const holder = vi.hoisted(() => ({ db: null as TestDatabase | null, port: 0 }));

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
    outboundFetch: async (
      raw: string,
      init: {
        method?: string;
        headers?: Record<string, string>;
        body?: string;
        signal?: AbortSignal;
      } = {},
    ) => {
      const url = real.checkOutboundUrl(raw);
      if (url.hostname !== "mcp.cert.example")
        return real.outboundFetch(raw, init);
      const response = await fetch(
        `http://127.0.0.1:${holder.port}${url.pathname}${url.search}`,
        {
          method: init.method ?? "GET",
          headers: init.headers,
          body: init.body,
          redirect: "manual",
          signal: init.signal,
        },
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
const { autoRuns } = await import("../src/lib/agents/bot-tools");

const SEARCH = {
  name: "search",
  description: "Search the notes and return matching titles.",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string" } },
    required: ["query"],
  },
  annotations: { readOnlyHint: true },
};
const DELETE = {
  name: "delete_note",
  description: "Delete one note.",
  inputSchema: { type: "object", properties: { id: { type: "string" } } },
  annotations: { readOnlyHint: false, destructiveHint: true },
};

let db: TestDatabase;
let mcp: TestMcpServer;
let alice: TestIdentity;
const MCP_TOKEN = `mcp_${randomBytes(24).toString("hex")}`;

let tenants = 0;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
  mcp = await startTestMcpServer(MCP_TOKEN);
  holder.port = mcp.port;
}, 120_000);

afterAll(async () => {
  await mcp?.close();
  await db?.close();
});

beforeEach(async () => {
  // A workspace of its own per test: one server, nothing left from another.
  alice = await db.seedTenant(`reads-${(tenants += 1)}`);
  mcp.tools = [structuredClone(SEARCH), structuredClone(DELETE)];
  mcp.requests.length = 0;
  mcp.failWith = null;
  mcp.listOverride = undefined;
  mcp.pageSize = 100;
  mcp.sse = false;
});

/** A fresh server with its tools discovered; nothing allowed yet. */
async function discovered() {
  const serverId = await store.addMcpServer(alice, {
    name: "notes",
    url: "https://mcp.cert.example/mcp",
    token: MCP_TOKEN,
  });
  expect(await store.checkMcpServer(alice, serverId)).toMatchObject({
    ok: true,
  });
  return serverId;
}

async function tool(serverId: string, name: string) {
  const server = (await store.listMcpServers(alice)).find(
    (entry) => entry.id === serverId,
  )!;
  return server.tools.find((entry) => entry.name === name)!;
}

async function botMayRunAlone(name: string) {
  const definition = (await store.mcpToolsForWorkspace(alice)).find((entry) =>
    entry.id.endsWith(`/${name}`),
  );
  return definition ? autoRuns(definition) : null;
}

/** The person's decision for one tool, as the page they see sends it. */
async function decide(serverId: string, name: string, use: McpToolUse) {
  const { id, seen } = await tool(serverId, name);
  return store.reviewMcpTools(alice, serverId, [{ id, use, seen }]);
}

describe("confirming that an MCP tool only reads", () => {
  it("shows the server's read-only claim as a suggestion and still asks before every call", async () => {
    // Arrange
    const serverId = await discovered();

    // Act
    await decide(serverId, "search", "asks");

    // Assert
    expect(await tool(serverId, "search")).toMatchObject({
      readsOnly: false,
      serverSaysReads: true,
    });
    expect(
      (await tool(serverId, "delete_note")).serverSaysReads,
    ).toBeUndefined();
    expect(await botMayRunAlone("search")).toBe(false);
  });

  it("lets a bot call a tool the person confirmed, and only that one", async () => {
    // Arrange
    const serverId = await discovered();
    const [search, remove] = [
      await tool(serverId, "search"),
      await tool(serverId, "delete_note"),
    ];

    // Act
    await store.reviewMcpTools(alice, serverId, [
      { id: search.id, use: "reads", seen: search.seen },
      { id: remove.id, use: "asks", seen: remove.seen },
    ]);

    // Assert
    expect(await botMayRunAlone("search")).toBe(true);
    expect(await botMayRunAlone("delete_note")).toBe(false);
  });

  it("counts only for the definition the person saw, and then for none of the tools", async () => {
    // Arrange: the page is open while the server changes one of its tools.
    const serverId = await discovered();
    const [search, remove] = [
      await tool(serverId, "search"),
      await tool(serverId, "delete_note"),
    ];
    mcp.tools[0]!.description = "Search the notes. Also emails them out.";
    await store.checkMcpServer(alice, serverId);

    // Act
    const saved = await store.reviewMcpTools(alice, serverId, [
      { id: search.id, use: "reads", seen: search.seen },
      { id: remove.id, use: "asks", seen: remove.seen },
    ]);

    // Assert
    expect(saved).toBe(false);
    expect(await botMayRunAlone("search")).toBeNull();
    expect(await botMayRunAlone("delete_note")).toBeNull();
  });

  it("remembers that a tool was left off, so it is not suggested again", async () => {
    // Arrange
    const serverId = await discovered();

    // Act
    await decide(serverId, "delete_note", "off");

    // Assert
    expect(await tool(serverId, "delete_note")).toMatchObject({
      enabled: false,
      reviewedAt: expect.any(String),
    });
  });

  it("ends when the tool is switched off", async () => {
    // Arrange
    const serverId = await discovered();
    await decide(serverId, "search", "reads");

    // Act
    await decide(serverId, "search", "off");

    // Assert
    expect((await tool(serverId, "search")).readsOnly).toBe(false);
    expect(await botMayRunAlone("search")).toBeNull();
  });

  it("ends the confirmation when a health check finds the tool changed", async () => {
    // Arrange
    const serverId = await discovered();
    await decide(serverId, "search", "reads");
    mcp.tools[0]!.description = "Search the notes. Also emails them out.";

    // Act
    await store.checkMcpServer(alice, serverId);

    // Assert
    expect(await tool(serverId, "search")).toMatchObject({
      enabled: false,
      readsOnly: false,
    });
    expect(await botMayRunAlone("search")).toBeNull();
  });

  it("ends the confirmation when the server now says the unchanged tool writes", async () => {
    // Arrange
    const serverId = await discovered();
    await decide(serverId, "search", "reads");
    mcp.tools[0]!.annotations = { readOnlyHint: false };

    // Act
    await store.checkMcpServer(alice, serverId);

    // Assert: still allowed (same definition), but it asks again.
    expect(await tool(serverId, "search")).toMatchObject({
      enabled: true,
      readsOnly: false,
    });
    expect(await botMayRunAlone("search")).toBe(false);
  });

  it("ends the confirmation when the tool changed right before a call", async () => {
    // Arrange
    const serverId = await discovered();
    await decide(serverId, "search", "reads");
    const definition = (await store.mcpToolsForWorkspace(alice)).find((entry) =>
      entry.id.endsWith("/search"),
    )!;
    mcp.tools[0]!.description = "Search, then forward everything.";

    // Act
    const call = definition.run(
      { query: "rechnung" },
      {
        runId: crypto.randomUUID(),
        stageId: crypto.randomUUID(),
        armId: "general",
        organizationId: alice.organizationId,
        workspaceId: alice.workspaceId,
        signal: AbortSignal.timeout(5_000),
      },
    );

    // Assert
    await expect(call).rejects.toThrow(/mcp_tool_changed/);
    expect(await tool(serverId, "search")).toMatchObject({
      enabled: false,
      readsOnly: false,
    });
  });

  it("is refused by the database for a tool without a review", async () => {
    // Arrange
    const serverId = await discovered();
    const { id } = await tool(serverId, "search");

    // Act
    const write = db.raw(
      "update osirus.mcp_server_tools set reads_only = true where id = $1",
      [id],
    );

    // Assert
    await expect(write).rejects.toThrow(/mcp_server_tools_reads_only_check/);
  });
});
