import {
  afterAll,
  afterEach,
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

// Osirus as an MCP server (customer review 2026-12-01): personal access
// tokens and the /api/mcp-server route, against the real schema.

const state = vi.hoisted(() => ({
  user: null as null | { id: string; email: string; name: string },
  identity: null as TestIdentity | null,
}));
const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));

vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));

vi.mock("@/lib/auth/server", () => ({
  requireAuthConfiguration: () => undefined,
  auth: {
    getSession: async () => ({
      data: state.user ? { user: state.user } : null,
    }),
  },
}));

vi.mock("@/lib/auth/bootstrap", () => ({
  bootstrapProductIdentity: async () => state.identity,
}));

const { POST: mcp, GET: mcpGet } =
  await import("../src/app/api/mcp-server/route");
const { GET: listTokens, POST: createToken } =
  await import("../src/app/api/account/access-tokens/route");
const { DELETE: revokeToken } =
  await import("../src/app/api/account/access-tokens/[tokenId]/route");
const { resetGatewayModelCache } = await import("../src/lib/gateway/models");

let db: TestDatabase;
let tenant: TestIdentity;

function sse(frames: unknown[]) {
  return new Response(
    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") +
      "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  );
}

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  tenant = await db.seedTenant(`mcp-${Math.random().toString(36).slice(2, 8)}`);
  state.identity = tenant;
  state.user = { id: tenant.userId, email: "mcp@example.test", name: "MCP" };
  process.env.OPENROUTER_API_KEY = "or-test-key";
  resetGatewayModelCache();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/models"))
      return Response.json({
        data: [
          {
            id: "qwen/qwen3-235b-a22b:free",
            pricing: { prompt: "0", completion: "0" },
          },
        ],
      });
    return sse([
      {
        choices: [
          {
            delta: { content: "MVCC heißt: Leser blockieren keine Schreiber." },
          },
        ],
      },
      { choices: [], usage: { prompt_tokens: 20, completion_tokens: 9 } },
    ]);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.OPENROUTER_API_KEY;
});

function browser(path: string, init: RequestInit = {}) {
  return new Request(`https://osirus.test${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      origin: "https://osirus.test",
      ...(init.headers ?? {}),
    },
  });
}

async function newToken(name = "Claude Code") {
  const response = await createToken(
    browser("/api/account/access-tokens", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as {
    token: { id: string; token: string; prefix: string };
  };
  return body.token;
}

function rpc(
  token: string | null,
  message: unknown,
  headers: HeadersInit = {},
) {
  return mcp(
    new Request("https://osirus.test/api/mcp-server", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: JSON.stringify(message),
    }),
  );
}

describe("access tokens", () => {
  it("are shown once, stored as a hash, listed without the secret and revoked at once", async () => {
    const created = await newToken();
    expect(created.token).toMatch(/^osk_[A-Za-z0-9_-]{43}$/);
    const stored = await db.raw<{ token_hash: string; prefix: string }>(
      "select token_hash, prefix from osirus.access_tokens where id = $1",
      [created.id],
    );
    expect(stored[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(created.token);
    expect(stored[0]?.prefix).toBe(created.token.slice(0, 8));

    const listed = (await (await listTokens()).json()) as {
      tokens: Array<Record<string, unknown>>;
    };
    expect(listed.tokens).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(created.token);

    expect(
      (await rpc(created.token, { jsonrpc: "2.0", id: 1, method: "ping" }))
        .status,
    ).toBe(200);
    const revoked = await revokeToken(
      browser(`/api/account/access-tokens/${created.id}`, { method: "DELETE" }),
      { params: Promise.resolve({ tokenId: created.id }) },
    );
    expect(revoked.status).toBe(200);
    expect(
      (await rpc(created.token, { jsonrpc: "2.0", id: 2, method: "ping" }))
        .status,
    ).toBe(401);
  });

  it("cannot be revoked by another person", async () => {
    const created = await newToken();
    const other = await db.seedTenant(
      `mcp-other-${Math.random().toString(36).slice(2, 8)}`,
    );
    state.identity = other;
    state.user = { id: other.userId, email: "o@example.test", name: "O" };
    const attempt = await revokeToken(
      browser(`/api/account/access-tokens/${created.id}`, { method: "DELETE" }),
      { params: Promise.resolve({ tokenId: created.id }) },
    );
    expect(attempt.status).toBe(404);
    expect(
      (await rpc(created.token, { jsonrpc: "2.0", id: 1, method: "ping" }))
        .status,
    ).toBe(200);
  });

  it("stops working when its person leaves the workspace", async () => {
    const created = await newToken();
    await db.raw(
      "delete from osirus.workspace_memberships where user_id = $1",
      [tenant.userId],
    );
    expect(
      (await rpc(created.token, { jsonrpc: "2.0", id: 1, method: "ping" }))
        .status,
    ).toBe(401);
  });
});

describe("POST /api/mcp-server", () => {
  it("asks for a token, and refuses foreign origins and unknown versions", async () => {
    const none = await rpc(null, { jsonrpc: "2.0", id: 1, method: "ping" });
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toMatch(/^Bearer /);
    const forged = await rpc("osk_" + "a".repeat(43), {
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
    });
    expect(forged.status).toBe(401);

    const { token } = await newToken();
    const foreign = await rpc(
      token,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { origin: "https://evil.example" },
    );
    expect(foreign.status).toBe(403);
    const version = await rpc(
      token,
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { "mcp-protocol-version": "2031-01-01" },
    );
    expect(version.status).toBe(400);
    expect((await mcpGet()).status).toBe(405);
  });

  it("initializes, lists its tools and acknowledges notifications with 202", async () => {
    const { token } = await newToken();
    const init = (await (
      await rpc(token, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {} },
      })
    ).json()) as { result: { protocolVersion: string } };
    expect(init.result.protocolVersion).toBe("2025-06-18");

    const note = await rpc(
      token,
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { "mcp-protocol-version": "2025-06-18" },
    );
    expect(note.status).toBe(202);
    expect(await note.text()).toBe("");

    const list = (await (
      await rpc(token, { jsonrpc: "2.0", id: 2, method: "tools/list" })
    ).json()) as { result: { tools: Array<{ name: string }> } };
    expect(list.result.tools.map((tool) => tool.name)).toEqual([
      "ask_osirus",
      "list_bots",
      "ask_bot",
      "list_approvals",
      "get_quota",
      "start_code_task",
      "get_code_task",
    ]);
  });

  it("answers ask_osirus through the gateway and charges the person's quota", async () => {
    const { token } = await newToken();
    const answer = (await (
      await rpc(token, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "ask_osirus", arguments: { message: "Was ist MVCC?" } },
      })
    ).json()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    expect(answer.result.isError).toBe(false);
    expect(answer.result.content[0]?.text).toContain(
      "Leser blockieren keine Schreiber",
    );
    const calls = await db.raw<{ surface: string }>(
      `select request_metadata->>'surface' as surface from osirus.model_calls
        where request_metadata->>'userId' = $1`,
      [tenant.userId],
    );
    expect(calls.map((row) => row.surface)).toEqual(["mcp"]);
  });

  it("lists bots, asks one by name and names the ones there are when it is wrong", async () => {
    const { token } = await newToken();
    const { createAgent } = await import("../src/lib/agents/store");
    await createAgent({
      identity: tenant,
      name: "Ada",
      systemPrompt: "Research Analyst für Wettbewerber.\nZitiere Quellen.",
      modelId: "qwen/qwen3-235b-a22b:free",
    });
    const listed = (await (
      await rpc(token, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "list_bots", arguments: {} },
      })
    ).json()) as { result: { content: Array<{ text: string }> } };
    expect(listed.result.content[0]?.text).toBe(
      "- Ada: Research Analyst für Wettbewerber.",
    );

    const wrong = (await (
      await rpc(token, {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "ask_bot", arguments: { bot: "Bob", message: "Hi" } },
      })
    ).json()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    expect(wrong.result.isError).toBe(true);
    expect(wrong.result.content[0]?.text).toContain("Vorhanden: Ada");

    const asked = (await (
      await rpc(token, {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "ask_bot", arguments: { bot: "ada", message: "Hi" } },
      })
    ).json()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    expect(asked.result.isError).toBe(false);
  });

  it("shows approvals and quota, read-only", async () => {
    const { token } = await newToken();
    const approvals = (await (
      await rpc(token, {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "list_approvals", arguments: {} },
      })
    ).json()) as { result: { content: Array<{ text: string }> } };
    expect(approvals.result.content[0]?.text).toBe(
      "Nichts wartet auf deine Freigabe.",
    );
    const quota = (await (
      await rpc(token, {
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: { name: "get_quota", arguments: {} },
      })
    ).json()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    expect(quota.result.isError).toBe(false);
    expect(quota.result.content[0]?.text).toMatch(
      /5-Stunden-Kontingent: \d+ % frei/,
    );
  });

  // Owner's request 2026-12-06: Code from an MCP client, with every check the
  // browser's start makes (runtime/start.ts).
  it("starts Code only in a repository the person shared, and reads runs back", async () => {
    // Arrange
    const { token } = await newToken();
    const call = async (name: string, args: Record<string, unknown>) =>
      (await (
        await rpc(token, {
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: { name, arguments: args },
        })
      ).json()) as {
        result: { isError: boolean; content: Array<{ text: string }> };
      };

    // Act: a repository without a GitHub connection, then a run id that is
    // not the caller's, then one of their own.
    const refused = await call("start_code_task", {
      repository: "someone/elsewhere",
      task: "Fix the failing test",
    });
    const unknown = await call("get_code_task", {
      run_id: "00000000-0000-4000-8000-000000000000",
    });
    const own = await db.seedRun(tenant);
    const read = await call("get_code_task", { run_id: own.runId });

    // Assert: refused by the grant check, nothing started; RLS hides other
    // runs; the person's own run is described.
    expect(refused.result.isError).toBe(true);
    expect(refused.result.content[0]?.text).not.toMatch(/Gestartet/);
    const runs = await db.raw<{ count: string }>(
      `select count(*)::text as count from osirus.runs
        where requested_by = $1 and input->>'surface' = 'coding'`,
      [tenant.userId],
    );
    expect(runs[0]?.count).toBe("0");
    expect(unknown.result.isError).toBe(true);
    expect(unknown.result.content[0]?.text).toBe("Diesen Lauf gibt es nicht.");
    expect(read.result.isError).toBe(false);
    expect(read.result.content[0]?.text).toMatch(/^Status: arbeitet/);
  });

  it("answers a batch, skipping the notifications in it", async () => {
    const { token } = await newToken();
    const batch = (await (
      await rpc(token, [
        { jsonrpc: "2.0", id: 1, method: "ping" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "ping" },
      ])
    ).json()) as Array<{ id: number }>;
    expect(batch.map((answer) => answer.id)).toEqual([1, 2]);
  });
});
