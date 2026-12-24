import { randomBytes } from "node:crypto";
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

// The owner's key pool: a model-service key saved in the product is checked
// with its service, sealed, and used in place of the environment's key on
// every instance, without a deployment.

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

process.env.OSIRUS_CONNECTOR_KEY = randomBytes(32).toString("hex");
const { env, serverKeys } = await import("../src/lib/env");
env.OSIRUS_CONNECTOR_KEY = process.env.OSIRUS_CONNECTOR_KEY;
// The pool reads the database only where there is one.
env.DATABASE_URL = "postgres://pool.test/osirus";

const { poolKey, poolReady, resetPool, setPoolKeys } =
  await import("../src/lib/platform-keys");
const { configuredProviders } = await import("../src/lib/gateway/providers");
const { listGatewayModels, resetGatewayModelCache } =
  await import("../src/lib/gateway/models");
const { keysReady } = await import("../src/lib/gateway/platform-key-store");
const { resealLegacySecrets } = await import("../src/lib/connectors/reseal");
const { GET: listKeys, POST: saveKey } =
  await import("../src/app/api/owner/model-keys/route");
const { DELETE: deleteKey } =
  await import("../src/app/api/owner/model-keys/[service]/route");

const POOL_KEY = "gsk_pool_test_key_1234567890WXYZ";
const GROQ_MODELS = "https://api.groq.com/openai/v1/models";

let db: TestDatabase;
let tenant: TestIdentity;
let accepted: boolean;
let asked: Array<{ url: string; auth: string | null }>;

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

const save = (service: string, key: string) =>
  saveKey(
    browser("/api/owner/model-keys", {
      method: "POST",
      body: JSON.stringify({ service, key }),
    }),
  );

const remove = (service: string) =>
  deleteKey(browser(`/api/owner/model-keys/${service}`, { method: "DELETE" }), {
    params: Promise.resolve({ service }),
  });

async function makeOwner(identity: TestIdentity) {
  const email = `boss-${identity.userId.slice(0, 8)}@example.test`;
  await db.raw(
    `update neon_auth."user" set email = $2, "emailVerified" = true where id = $1`,
    [identity.userId, email],
  );
  process.env.OSIRUS_OWNER_EMAILS = email;
  env.OSIRUS_OWNER_EMAILS = email;
}

describe("the pool's keys in memory", () => {
  beforeEach(() => resetPool());

  it("makes the first request on an instance wait for the keys and later ones not", async () => {
    let reads = 0;
    await poolReady(async () => {
      reads += 1;
      return new Map([["groq", "gsk-first"]]);
    }, 1_000);
    expect(poolKey("groq")).toBe("gsk-first");

    const later = poolReady(async () => {
      reads += 1;
      return new Map();
    }, 30_000);
    expect(later).toBeUndefined();
    expect(reads).toBe(1);

    let finish!: (keys: Map<string, string>) => void;
    const slow = () =>
      new Promise<Map<string, string>>((resolve) => {
        finish = resolve;
      });
    await poolReady(slow, 62_000);
    expect(poolKey("groq")).toBe("gsk-first");

    finish(new Map([["groq", "gsk-second"]]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(poolKey("groq")).toBe("gsk-second");
  });

  it("keeps the keys it read when the database cannot be read later", async () => {
    await poolReady(async () => new Map([["groq", "gsk-kept"]]), 1_000);

    await poolReady(async () => {
      throw new Error("database away");
    }, 62_000);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(poolKey("groq")).toBe("gsk-kept");
  });

  it("lets a request through without keys when the first reading fails", async () => {
    await poolReady(async () => {
      throw new Error("database away");
    }, 1_000);

    expect(poolKey("groq")).toBeNull();
  });

  it("uses the owner's key in place of the environment's keys for that service", () => {
    process.env.OPENROUTER_API_KEY = "or-environment-key";
    setPoolKeys(new Map([["openrouter", "or-pool-key"]]));

    const openRouter = configuredProviders().find(
      (provider) => provider.id === "openrouter",
    );

    expect(openRouter?.keys).toEqual(["or-pool-key"]);
    delete process.env.OPENROUTER_API_KEY;
  });

  it("brings a service without a key in the environment into the gateway", () => {
    expect(configuredProviders().some((p) => p.id === "groq")).toBe(false);

    setPoolKeys(new Map([["groq", "gsk-new-service"]]));

    expect(
      configuredProviders().find((provider) => provider.id === "groq")?.keys,
    ).toEqual(["gsk-new-service"]);
  });

  it("answers UnoRouter calls with the owner's key alone", () => {
    setPoolKeys(new Map([["unorouter", "uno-pool-key"]]));

    expect(serverKeys()).toEqual(["uno-pool-key"]);
  });
});

describe("the owner's key pool", () => {
  beforeAll(async () => {
    db = await createTestDatabase();
    holder.db = db;
  }, 120_000);

  afterAll(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    tenant = await db.seedTenant(
      `pool-${Math.random().toString(36).slice(2, 8)}`,
    );
    state.identity = tenant;
    state.user = { id: tenant.userId, email: "pool@example.test", name: "P" };
    await db.raw(`delete from osirus.platform_keys`);
    resetGatewayModelCache();
    accepted = true;
    asked = [];
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        asked.push({
          url,
          auth: new Headers(init?.headers).get("authorization"),
        });
        if (url === GROQ_MODELS)
          return accepted
            ? Response.json({
                data: [
                  { id: "openai/gpt-oss-120b" },
                  { id: "llama-4-70b-versatile" },
                ],
              })
            : new Response('{"error":"invalid key"}', { status: 401 });
        return new Response("{}", { status: 404 });
      },
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.OSIRUS_OWNER_EMAILS;
    env.OSIRUS_OWNER_EMAILS = undefined;
  });

  it("does not exist for someone who is not an owner", async () => {
    const saved = await save("groq", POOL_KEY);
    const listed = await listKeys();
    const removed = await remove("groq");

    expect([saved.status, listed.status, removed.status]).toEqual([
      404, 404, 404,
    ]);
    expect(asked).toEqual([]);
    expect(await db.raw(`select 1 from osirus.platform_keys`)).toEqual([]);
  });

  it("checks an owner's key with the service, seals it and never sends it back", async () => {
    await makeOwner(tenant);

    const response = await save("groq", POOL_KEY);
    const body = await response.text();

    expect(response.status).toBe(201);
    expect(asked).toEqual([{ url: GROQ_MODELS, auth: `Bearer ${POOL_KEY}` }]);
    expect(body).not.toContain(POOL_KEY);
    expect(JSON.parse(body).key).toMatchObject({
      service: "groq",
      last4: "WXYZ",
      models: 2,
    });
    const [row] = await db.raw<{ key_sealed: string; saved_by: string }>(
      `select key_sealed, saved_by from osirus.platform_keys where service = 'groq'`,
    );
    expect(row?.key_sealed.startsWith("v2.")).toBe(true);
    expect(row?.key_sealed).not.toContain(POOL_KEY);
    expect(row?.saved_by).toBe(tenant.userId);
  });

  it("offers the service's models as soon as the key is saved", async () => {
    await makeOwner(tenant);
    const before = await listGatewayModels();

    await save("groq", POOL_KEY);
    const after = await listGatewayModels();

    expect(before.providers.some((p) => p.id === "groq")).toBe(false);
    expect(after.providers.find((p) => p.id === "groq")).toMatchObject({
      ok: true,
      models: 2,
    });
  });

  it("reaches an instance that did not see the key being saved", async () => {
    await makeOwner(tenant);
    await save("groq", POOL_KEY);
    resetGatewayModelCache();
    expect(poolKey("groq")).toBeNull();

    await keysReady();

    expect(poolKey("groq")).toBe(POOL_KEY);
  });

  it("keeps nothing when the service refuses the key", async () => {
    await makeOwner(tenant);
    accepted = false;

    const response = await save("groq", POOL_KEY);

    expect(response.status).toBe(422);
    expect(await response.text()).not.toContain(POOL_KEY);
    expect(await db.raw(`select 1 from osirus.platform_keys`)).toEqual([]);
    expect(poolKey("groq")).toBeNull();
  });

  it("refuses a service the gateway does not know", async () => {
    await makeOwner(tenant);

    const response = await save("own-openai", POOL_KEY);

    expect(response.status).toBe(400);
    expect(asked).toEqual([]);
  });

  it("holds one key per service: a new one replaces the old", async () => {
    await makeOwner(tenant);
    await save("groq", POOL_KEY);

    await save("groq", "gsk_second_account_key_0000ABCD");

    const rows = await db.raw<{ last4: string }>(
      `select last4 from osirus.platform_keys where service = 'groq'`,
    );
    expect(rows).toEqual([{ last4: "ABCD" }]);
    expect(poolKey("groq")).toBe("gsk_second_account_key_0000ABCD");
  });

  it("lists saved keys by their last four characters only", async () => {
    await makeOwner(tenant);
    await save("groq", POOL_KEY);

    const response = await listKeys();
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(body).not.toContain(POOL_KEY);
    expect(JSON.parse(body).keys).toMatchObject([
      { service: "groq", last4: "WXYZ" },
    ]);
  });

  it("takes the service out again when the owner removes the key", async () => {
    await makeOwner(tenant);
    await save("groq", POOL_KEY);

    const response = await remove("groq");

    expect(response.status).toBe(200);
    expect(poolKey("groq")).toBeNull();
    expect(configuredProviders().some((p) => p.id === "groq")).toBe(false);
    expect(await db.raw(`select 1 from osirus.platform_keys`)).toEqual([]);
  });

  it("re-seals a pool key when the sealing key is rotated", async () => {
    await makeOwner(tenant);
    await save("groq", POOL_KEY);
    const [before] = await db.raw<{ key_sealed: string }>(
      `select key_sealed from osirus.platform_keys`,
    );
    const earlier = env.OSIRUS_CONNECTOR_KEY;
    env.OSIRUS_CONNECTOR_KEY = randomBytes(32).toString("hex");
    env.OSIRUS_CONNECTOR_KEY_PREVIOUS = earlier;

    const result = await resealLegacySecrets();
    resetGatewayModelCache();
    await keysReady();

    const [after] = await db.raw<{ key_sealed: string }>(
      `select key_sealed from osirus.platform_keys`,
    );
    expect(result.platformKeys).toEqual({ resealed: 1, unreadable: 0 });
    expect(after?.key_sealed).not.toBe(before?.key_sealed);
    expect(poolKey("groq")).toBe(POOL_KEY);
    env.OSIRUS_CONNECTOR_KEY = earlier;
    env.OSIRUS_CONNECTOR_KEY_PREVIOUS = undefined;
  });
});
