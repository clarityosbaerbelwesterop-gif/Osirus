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
  BROWSER,
  LiveMachines,
  openSites,
  wakeBrowser,
  type Answer,
  type Visit,
} from "./helpers/live-machine";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";
import type { SandboxDriver } from "../src/lib/sandbox/driver";
import type { LiveEvent, LiveView } from "../src/lib/live/view";

// The routes as the screen uses them: real guards, real store, a real
// browser on the "cloud computer". Played are only the sign-in, the websites
// and the model at the other end of the line.

const world = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  me: null as { userId: string } | null,
  driver: null as SandboxDriver | null,
  after: [] as Promise<unknown>[],
}));
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({
  after: (work: () => Promise<unknown>) => void world.after.push(work()),
}));
vi.mock("../src/lib/db/client", () => ({
  queryAs: (u: string, t: string, p?: unknown[]) => world.db!.queryAs(u, t, p),
  querySystem: (t: string, p?: unknown[]) => world.db!.querySystem(t, p),
}));
vi.mock("../src/lib/product/session", () => ({
  loadProductSession: async () =>
    world.me && {
      user: { id: world.me.userId, email: null, name: "Test" },
      identity: world.me,
    },
}));
vi.mock("../src/lib/sandbox", () => ({
  resolveSandbox: async () => world.driver,
}));
vi.mock("node:dns/promises", async (original) => ({
  ...(await original<typeof import("node:dns/promises")>()),
  lookup: async () => [{ address: "93.184.216.34", family: 4 }],
}));

process.env.OSIRUS_CONNECTOR_KEY = randomBytes(32).toString("hex");
const { env } = await import("../src/lib/env");
env.OSIRUS_CONNECTOR_KEY = process.env.OSIRUS_CONNECTOR_KEY;
const { resetGatewayModelCache } = await import("../src/lib/gateway/models");
const { resetOwnKeyModelCache, saveOwnKey } =
  await import("../src/lib/byok/store");
const { findMachine, machineName, order } =
  await import("../src/lib/live/machine");
const { endSession } = await import("../src/lib/live/store");
const live = await import("../src/app/api/live/route");
const routes = {
  stream: (await import("../src/app/api/live/[sessionId]/stream/route")).POST,
  say: (await import("../src/app/api/live/[sessionId]/say/route")).POST,
  approval: (await import("../src/app/api/live/[sessionId]/approval/route"))
    .POST,
  control: (await import("../src/app/api/live/[sessionId]/control/route")).POST,
  input: (await import("../src/app/api/live/[sessionId]/input/route")).POST,
  stop: (await import("../src/app/api/live/[sessionId]/stop/route")).POST,
};
type Name = keyof typeof routes;

const html = (title: string, body: string) =>
  `<!doctype html><html lang="de"><head><title>${title}</title></head><body>${body}</body></html>`;

function answer({ path, method }: Visit): Answer {
  switch (path.split("?")[0]) {
    case "/kontakt":
      return method === "POST"
        ? { status: 303, headers: { location: "/danke" } }
        : html(
            "Kontakt",
            `<form action="/kontakt" method="post"><label>Name <input name="name"></label><button>Absenden</button></form>`,
          );
    case "/danke":
      return html("Danke", "<p>Angekommen</p>");
    case "/anmelden":
      return html(
        "Anmelden",
        `<form action="/anmelden" method="post"><input type="password" name="pw" autofocus style="position:absolute;left:0;top:0;width:200px;height:40px"></form>`,
      );
    case "/frage":
      return html(
        "Frage",
        `<button type="button" style="position:absolute;left:0;top:0;width:200px;height:40px" onclick="document.title=confirm('Alles leeren?')?'geleert':'behalten'">Leeren</button>`,
      );
    default:
      return null;
  }
}

const request = (body: unknown = {}, origin = "https://osirus.test") =>
  new Request("https://osirus.test/api/live", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify(body),
  });
const start = (body: unknown = { goal: "Schreib dem Laden" }) =>
  live.POST(request(body));
const call = (name: Name, id: string, body?: unknown) =>
  routes[name](request(body), { params: Promise.resolve({ sessionId: id }) });

let db: TestDatabase;
let me: TestIdentity;

beforeAll(async () => {
  db = await createTestDatabase();
  world.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  me = await db.seedTenant("live-routes");
  world.me = me;
  world.after = [];
  vi.stubEnv("OSIRUS_MODEL_SOURCE", "unorouter");
  vi.stubEnv("UNOROUTER_API_KEY_1", "plan-key");
  resetGatewayModelCache();
  resetOwnKeyModelCache();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const onPlan = (plan = "pro") =>
  db.raw(
    `insert into osirus.billing_subscriptions
       (stripe_subscription_id, user_id, stripe_customer_id, plan, status)
     values ($1, $2, $3, $4, 'active')`,
    [`sub_${me.userId}`, me.userId, `cus_${me.userId}`, plan],
  );
const spend = (usd: number) =>
  db.raw(
    `insert into osirus.model_calls
       (organization_id, workspace_id, provider, model, logical_role, status,
        request_metadata, estimated_cost_usd, completed_at)
     values ($1, $2, 'unorouter', 'x', 'CHAT', 'completed', $3, $4, now())`,
    [
      me.organizationId,
      me.workspaceId,
      JSON.stringify({ userId: me.userId, gateway: true }),
      usd,
    ],
  );

/** The services behind the line: their lists of models, and one model. */
function serving(model: (words: string) => string = () => "{}") {
  vi.stubGlobal(
    "fetch",
    async (target: RequestInfo | URL, init?: RequestInit) => {
      const url = String(target);
      if (url === "https://api.openai.com/v1/models")
        return Response.json({ data: [{ id: "gpt-6" }] });
      if (url.endsWith("/models"))
        return Response.json({
          data: ["claude-sonnet-5-6", "gpt-5.6-luna", "grok-4.7"].map((id) => ({
            id,
          })),
        });
      const { messages } = JSON.parse(String(init?.body)) as {
        messages: { content: string | { text?: string }[] }[];
      };
      const { content } = messages[1];
      const words = Array.isArray(content) ? (content[0].text ?? "") : content;
      return new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: model(words) } }] })}\n\n` +
          `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 4000, completion_tokens: 60 } })}\n\ndata: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  );
}

/** A computer nobody needs in this test: it only has to be offered. */
const offered = (configured = true) => {
  const removed: string[] = [];
  world.driver = {
    id: "none",
    availability: () => ({ configured }),
    remove: async (name: string) => removed.push(name) > 0,
  } as unknown as SandboxDriver;
  return removed;
};

describe("starting a session", () => {
  beforeEach(() => {
    serving();
    offered();
  });

  it.each([
    ["wide", 1024, 640],
    ["tall", 480, 640],
  ])("gives a %s computer for the task", async (shape, width, height) => {
    await onPlan();

    const response = await start({ goal: "  Finde eine Tasse ", shape });

    expect(response.status).toBe(201);
    expect((await response.json()).session).toMatchObject({
      goal: "Finde eine Tasse",
      demo: false,
      state: "starting",
      width,
      height,
    });
  });

  it("needs a signed-in person, on this site, with a task", async () => {
    await onPlan();

    expect((await start({ goal: " " })).status).toBe(400);
    expect((await start({ goal: "a", shape: "round" })).status).toBe(400);
    expect(
      (await live.POST(request({ goal: "a" }, "https://boese.example"))).status,
    ).toBe(403);
    world.me = null;
    expect((await start()).status).toBe(401);
    expect((await live.GET()).status).toBe(401);
  });

  it("hands back the open session instead of a second one", async () => {
    await onPlan();
    const { session } = await (await start()).json();

    const second = await start({ goal: "Etwas anderes" });

    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({
      error: "session_open",
      session: { id: session.id, goal: "Schreib dem Laden" },
    });
    expect((await (await live.GET()).json()).session.id).toBe(session.id);
  });

  it("first clears away a session whose time is long over", async () => {
    await onPlan();
    const removed = offered();
    const { session } = await (await start()).json();
    await db.raw(
      `update osirus.live_sessions set created_at = now() - interval '3 hours',
         machine_until = now() - interval '2 hours', machine = 'ready' where id = $1`,
      [session.id],
    );

    const next = await start();

    expect(next.status).toBe(201);
    expect((await next.json()).session.id).not.toBe(session.id);
    expect(removed).toEqual([machineName(me.userId, session.id)]);
  });

  it("is a small demo on the free plan, once in 24 hours", async () => {
    const first = await (await start()).json();
    expect(first.session).toMatchObject({ demo: true, maxSteps: 15 });
    await db.raw(
      `update osirus.live_sessions
          set machine = 'ready', created_at = now() - interval '23 hours',
              started_at = now() - interval '23 hours', ended_at = now(), end_reason = 'stopped'
        where id = $1`,
      [first.session.id],
    );

    const early = await start();

    expect(early.status).toBe(429);
    const refusal = await early.json();
    expect(refusal).toMatchObject({ error: "demo_used" });
    expect(refusal.message).toContain("Demo von Osirus Live");
    const wait = new Date(refusal.again).getTime() - Date.now();
    expect(wait / 60_000).toBeGreaterThan(58);
    expect(wait / 60_000).toBeLessThan(62);
    expect(Number(early.headers.get("retry-after"))).toBeGreaterThan(3400);

    await db.raw(
      "update osirus.live_sessions set created_at = now() - interval '25 hours' where id = $1",
      [first.session.id],
    );
    expect((await start()).status).toBe(201);
  });

  it("says so when the budget of the plan is spent", async () => {
    await onPlan();
    await spend(50);

    const response = await start();

    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: "quota_exhausted" });
  });

  it("goes on with the person's own key when the budget is spent", async () => {
    await onPlan();
    await spend(50);
    await saveOwnKey(me, "own-openai", "sk-own-test-key-1234567890ABCD");

    expect((await start()).status).toBe(201);
  });

  it("says so when there is no computer to be had", async () => {
    await onPlan();
    offered(false);

    const response = await start();

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: "computer_unavailable",
    });
    expect((await (await live.GET()).json()).session).toBeNull();
  });

  it("is limited to a few tries a minute", async () => {
    await onPlan();

    const answers = await Promise.all(Array.from({ length: 8 }, () => start()));

    const statuses = answers.map((response) => response.status).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409, 409, 429, 429]);
  });
});

describe("a session of somebody else", () => {
  it.each([
    ["stream", {}],
    ["say", { text: "Kauf mir was" }],
    ["approval", { id: crypto.randomUUID(), allowed: true }],
    ["control", { holder: "person" }],
    ["control", { holder: "osirus" }],
    ["input", { input: { do: "look" } }],
    ["stop", {}],
  ] as [Name, unknown][])(
    "is not found by %s %j, and nothing changes in it",
    async (name, body) => {
      await onPlan();
      serving();
      const removed = offered();
      const { session } = await (await start()).json();
      const before = await db.raw(
        "select * from osirus.live_sessions where id = $1",
        [session.id],
      );
      world.me = await db.seedTenant("stranger");

      const response = await call(name, session.id, body);

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "not_found" });
      expect(
        await db.raw("select * from osirus.live_sessions where id = $1", [
          session.id,
        ]),
      ).toEqual(before);
      expect(removed).toEqual([]);
      expect((await (await live.GET()).json()).session).toBeNull();
    },
  );

  it("is not found under a name that is no id either", async () => {
    offered();
    for (const name of Object.keys(routes) as Name[]) {
      const body = {
        stream: {},
        say: { text: "a" },
        approval: { id: crypto.randomUUID(), allowed: true },
        control: { holder: "osirus" },
        input: { input: { do: "look" } },
        stop: {},
      }[name];
      expect((await call(name, "../../etc", body)).status, name).toBe(404);
    }
  });
});

describe("what the routes refuse", () => {
  it.each([
    ["say", { text: "" }],
    ["say", { text: "a", retry: crypto.randomUUID() }],
    ["say", { text: "a".repeat(2001) }],
    ["approval", { id: "1", allowed: true }],
    ["approval", { id: crypto.randomUUID(), allowed: "yes" }],
    ["control", { holder: "somebody" }],
    ["input", { input: { do: "run", code: "1" } }],
    ["input", { input: { do: "key", key: "F12" } }],
    ["input", { input: { do: "open", url: "file:///etc/passwd" } }],
    ["input", { input: { do: "click", x: 1, y: 1, allow: true } }],
    ["stop", { all: true }],
  ] as [Name, unknown][])("%s with %j", async (name, body) => {
    offered();

    expect((await call(name, crypto.randomUUID(), body)).status).toBe(400);
  });
});

describe.skipIf(!BROWSER)(
  "a session from beginning to end",
  { timeout: 30_000 },
  () => {
    let sites: Awaited<ReturnType<typeof openSites>>;
    let machines: LiveMachines;

    beforeAll(async () => {
      await wakeBrowser();
      sites = await openSites(answer);
    }, 120_000);
    afterAll(() => sites?.close());
    beforeEach(() => {
      machines = new LiveMachines(sites.port);
      world.driver = machines;
      sites.visits.length = 0;
    });
    afterEach(async () => {
      await db.raw(
        "update osirus.live_sessions set ended_at = now(), end_reason = 'stopped' where user_id = $1 and ended_at is null",
        [me.userId],
      );
      await Promise.all(world.after);
      await machines.close();
    });

    /** What the page hears, as it hears it. */
    async function listen(id: string) {
      const response = await call("stream", id);
      expect(response.headers.get("content-type")).toContain(
        "text/event-stream",
      );
      const events: LiveEvent[] = [];
      let over = false;
      const reading = (async () => {
        const reader = response
          .body!.pipeThrough(new TextDecoderStream())
          .getReader();
        let rest = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          const parts = (rest + value).split("\n\n");
          rest = parts.pop()!;
          for (const part of parts)
            if (part.startsWith("data: "))
              events.push(JSON.parse(part.slice(6)) as LiveEvent);
        }
        over = true;
      })();
      const until = async (holds: (session: LiveView) => boolean) => {
        for (let i = 0; i < 400; i += 1) {
          const last = events.findLast((event) => event.type === "session");
          if (last?.type === "session" && holds(last.session))
            return last.session;
          if (over) break;
          await new Promise((done) => setTimeout(done, 50));
        }
        throw new Error(
          `never: ${JSON.stringify(events.slice(-3)).slice(0, 900)}`,
        );
      };
      return { events, until, reading };
    }

    /** A model that opens a page and then does nothing until it is spoken to. */
    const opening =
      (
        path: string,
        then: (words: string) => string = () =>
          '{"action":"ask","question":"Und jetzt?"}',
      ) =>
      (words: string) =>
        words.includes("No page is open yet")
          ? `{"action":"open","url":"https://laden.example${path}"}`
          : then(words);
    const numberOf = (words: string, name: string) =>
      Number(words.match(new RegExp(`\\[(\\d+)\\][^\\n]*"${name}"`))?.[1]);

    it("writes a message only after the person has allowed exactly that", async () => {
      await onPlan();
      serving(
        opening("/kontakt", (words) =>
          words.includes("Angekommen")
            ? '{"action":"done","result":"Deine Nachricht ist angekommen."}'
            : words.includes('contains "Ada"')
              ? `{"action":"click","element":${numberOf(words, "Absenden")}}`
              : `{"action":"type","element":${numberOf(words, "Name")},"text":"Ada"}`,
        ),
      );
      const { session } = await (await start()).json();
      const screen = await listen(session.id);

      const asked = await screen.until((s) => s.pending !== null);

      expect(asked.pending).toMatchObject({
        type: "approval",
        card: { page: "Kontakt · laden.example" },
      });
      expect(sites.visits.some((visit) => visit.method === "POST")).toBe(false);
      // An old card, or one of another action, opens nothing.
      const wrong = await call("approval", session.id, {
        id: crypto.randomUUID(),
        allowed: true,
      });
      expect(wrong.status).toBe(409);

      const allowed = await call("approval", session.id, {
        id: asked.pending!.id,
        allowed: true,
      });

      expect(allowed.status).toBe(200);
      const done = await screen.until((s) => s.state === "done");
      expect(done.result).toMatchObject({
        text: "Deine Nachricht ist angekommen.",
      });
      expect(
        sites.visits
          .filter((visit) => visit.method === "POST")
          .map((visit) => visit.body),
      ).toEqual(["name=Ada"]);
      expect(
        screen.events.filter((event) => event.type === "frame").length,
      ).toBeGreaterThan(1);

      const stopped = await call("stop", session.id);
      expect((await stopped.json()).session.state).toBe("ended");
      await screen.reading;
      expect(screen.events.at(-1)).toEqual({ type: "end", again: false });
      expect(machines.removed).toContain(machineName(me.userId, session.id));
      expect((await call("stop", session.id)).status).toBe(200);
    });

    /** A session whose computer shows a page while Osirus waits. */
    async function waitingOn(path: string) {
      await onPlan();
      serving(opening(path));
      const { session } = await (await start()).json();
      const screen = await listen(session.id);
      const waiting = await screen.until((s) => s.pending !== null);
      return { id: session.id as string, screen, waiting };
    }

    it("lets the person take the controls, and only then click and type", async () => {
      const { id, waiting } = await waitingOn("/anmelden");
      const type = { input: { do: "text", text: "geheim-7391" } };
      expect((await call("input", id, type)).status).toBe(409);

      const taken = await (
        await call("control", id, { holder: "person" })
      ).json();

      expect(taken.session.state).toBe("person");
      expect(taken.frame.image).toMatch(/^[\w+/=]{1000,}$/);
      expect(taken.frame.field).toEqual({ secret: true, multiline: false });
      // What Osirus had planned before is refused by the computer itself.
      const machine = await findMachine(machines, machineName(me.userId, id));
      expect(
        await order(machine, {
          do: "scroll",
          direction: "down",
          by: "osirus",
          word: waiting.revision,
        } as never),
      ).toMatchObject({ status: "stale" });

      const typed = await call("input", id, type);

      expect(typed.status).toBe(200);
      expect(await typed.json()).toMatchObject({ problem: null, asked: null });
      const [row] = await db.raw<{ all: string; personal: boolean }>(
        "select row_to_json(s)::text as all, personal from osirus.live_sessions s where id = $1",
        [id],
      );
      expect(row.personal).toBe(true);
      expect(row.all).not.toContain("geheim-7391");

      const back = await (
        await call("control", id, { holder: "osirus" })
      ).json();
      expect(back.session.state).not.toBe("person");
      expect((await call("input", id, type)).status).toBe(409);
    });

    it("shows the person the question of a page and passes on their yes to it", async () => {
      const { id } = await waitingOn("/frage");
      await call("control", id, { holder: "person" });
      const click = { do: "click", x: 50, y: 20 };

      const asked = await (await call("input", id, { input: click })).json();

      expect(asked.asked).toBe("Alles leeren?");
      expect(asked.frame.title).toBe("behalten");
      const yes = await (
        await call("input", id, {
          input: { ...click, accept: [asked.asked] },
        })
      ).json();
      expect(yes).toMatchObject({ asked: null, frame: { title: "geleert" } });
    });

    it("tells the person in plain words which address does not open", async () => {
      const { id } = await waitingOn("/kontakt");
      await call("control", id, { holder: "person" });

      const inside = await (
        await call("input", id, {
          input: { do: "open", url: "http://127.0.0.1:8080/" },
        })
      ).json();

      expect(inside).toMatchObject({
        frame: null,
        problem: "Diese Adresse lässt sich hier nicht öffnen.",
      });
    });

    it("ends the session when its computer has gone", async () => {
      const { id, screen } = await waitingOn("/kontakt");
      await call("control", id, { holder: "person" });
      await machines.remove(machineName(me.userId, id));

      const response = await call("input", id, { input: { do: "look" } });

      expect(response.status).toBe(410);
      const ended = await screen.until((s) => s.state === "ended");
      expect(ended.end?.reason).toBe("gone");
    });

    it("says so as well when the session has noticed it first", async () => {
      const { id, screen } = await waitingOn("/kontakt");
      await call("control", id, { holder: "person" });
      await endSession(me, id, "gone");
      await screen.until((s) => s.state === "ended");

      const response = await call("input", id, { input: { do: "look" } });

      expect(response.status).toBe(410);
      expect(await response.json()).toEqual({ error: "gone" });
    });

    it("counts a correction from the next step on", async () => {
      const heard: string[] = [];
      await onPlan();
      serving(
        opening("/kontakt", (words) => {
          heard.push(words);
          return heard.length > 1
            ? '{"action":"done","result":"Rot ist es."}'
            : '{"action":"ask","question":"Welche Farbe?"}';
        }),
      );
      const { session } = await (await start()).json();
      const screen = await listen(session.id);
      await screen.until((s) => s.pending !== null);

      const said = await call("say", session.id, { text: "Die rote" });

      expect((await said.json()).session.pending).toBeNull();
      await screen.until((s) => s.state === "done");
      expect(heard[0]).not.toContain("Die rote");
      expect(heard[1]).toMatch(/PERSON [0-9a-f]{12}: "Die rote"/);
    });
  },
);
