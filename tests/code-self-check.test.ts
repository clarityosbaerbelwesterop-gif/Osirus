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
import type { AgentDecision } from "../src/lib/agent/decision";
import type { ArmRuntime, ArmStageContext } from "../src/lib/arms/types";
import type {
  CommandResult,
  SandboxDriver,
  SandboxHandle,
} from "../src/lib/sandbox/driver";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";

// An autonomous Code run from its first edit to its last message: it checks
// its own work with the repository's checks, repairs what is red three times
// at most, opens one pull request, and says in plain words how it ended --
// also when it failed or was stopped.
//
// The real coding arm, worker, schema, git and test runner. Scripted are the
// model's decisions, GitHub's API and the push's address (a bare repository
// next to the checkout).

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  outfit: null as null | ((context: ArmStageContext) => ArmStageContext),
}));

vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));
vi.mock("../src/lib/arms/registry", async () => {
  const { CodingArm } = await import("../src/lib/arms/coding");
  const arm = new CodingArm();
  return {
    armFor: () => ({
      executeStage: (context: ArmStageContext) =>
        arm.executeStage(holder.outfit!(context)),
    }),
  };
});
vi.mock("../src/lib/connectors/github", async (original) => ({
  ...(await original<typeof import("../src/lib/connectors/github")>()),
  githubCredential: async () => "ghp_" + "t".repeat(36),
}));

const { CodingArm } = await import("../src/lib/arms/coding");
const { DbWorkspaceStore } = await import("../src/lib/coding/db-store");
const { selfCheck } = await import("../src/lib/coding/self-check");
const { settleCancellation } = await import("../src/lib/coding/report-run");
const { WorkspaceSession } = await import("../src/lib/coding/session");
const { persistGraph } = await import("../src/lib/runtime/dispatch");
const { RuntimeRepository } = await import("../src/lib/runtime/repository");
const { driveSlices, finalizeRun } = await import("../src/lib/runtime/worker");
const { LocalWorkspaceDriver } = await import("../src/lib/sandbox/local");

// Each run starts real test runners, one after the other.
vi.setConfig({ testTimeout: 60_000 });

let db: TestDatabase;
let tenant: TestIdentity;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});

const REPOSITORY = "https://github.com/acme/shop";
const FILES = (test = "node --test") => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "shop",
      private: true,
      type: "module",
      scripts: { test },
    }),
  },
  { path: "src/add.js", content: "export const add = (a, b) => a - b;\n" },
  {
    path: "test/add.test.js",
    content: [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'import { add } from "../src/add.js";',
      'test("adds", () => assert.equal(add(2, 3), 5));',
      "",
    ].join("\n"),
  },
];

/** The local driver, whose pushes to GitHub land in a repository next door. */
class NoGithubDriver implements SandboxDriver {
  readonly id = "local-no-github";
  private readonly local = new LocalWorkspaceDriver();
  availability() {
    return { configured: true as const, driver: this.id, reason: "test" };
  }
  async create(input: Parameters<SandboxDriver["create"]>[0]) {
    return this.redirected(await this.local.create(input));
  }
  async reattach(name: string) {
    const handle = await this.local.reattach(name);
    return handle && this.redirected(handle);
  }
  private redirected(handle: SandboxHandle): SandboxHandle {
    return new Proxy(handle, {
      get(target, property) {
        if (property === "runCommand")
          return (
            input: Parameters<SandboxHandle["runCommand"]>[0],
          ): Promise<CommandResult> =>
            target.runCommand({
              ...input,
              args: input.args?.map((arg) =>
                arg === `${REPOSITORY}.git` ? "../remote.git" : arg,
              ),
            });
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }
}

type PullRequest = {
  title: string;
  head: string;
  body: string;
  draft?: boolean;
};
const github = { opened: [] as PullRequest[], refuse: null as Response | null };
const cleanups: Array<() => Promise<unknown>> = [];

beforeEach(async () => {
  tenant = await db.seedTenant("self-check");
  github.opened = [];
  github.refuse = null;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (!String(url).startsWith("https://api.github.com/repos/acme/shop/pulls"))
      throw new Error(`unexpected request: ${url}`);
    if (github.refuse) return github.refuse.clone();
    const body = JSON.parse(String(init?.body)) as PullRequest;
    github.opened.push(body);
    return Response.json(
      {
        html_url: `${REPOSITORY}/pull/7`,
        number: 7,
        draft: body.draft === true,
      },
      { status: 201 },
    );
  });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  holder.outfit = null;
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const identity = () => ({
  userId: tenant.userId,
  organizationId: tenant.organizationId,
  workspaceId: tenant.workspaceId,
});

type Turn = AgentDecision | Error | ((prompt: string) => AgentDecision);

/** What the model provider answers while it is overloaded. */
const BUSY = Object.assign(new Error("busy"), {
  name: "ProviderError",
  code: "rate_limited",
});

/** A Code run whose repository is open and whose work is about to start. */
async function codeRun(options: {
  turns: Turn[];
  permission?: "ask" | "accept-edits" | "autonomous";
  test?: string;
  repository?: string;
}) {
  const { runId, stageId } = await db.seedRun(tenant);
  await db.raw("delete from osirus.run_stages where id = $1", [stageId]);
  await db.raw(
    "update osirus.runs set input = $2::jsonb, objective = $3 where id = $1",
    [
      runId,
      JSON.stringify({
        surface: "coding",
        coding: {
          repository: options.repository ?? REPOSITORY,
          branch: "main",
          effort: "mittel",
          model: "auto",
          permission: options.permission ?? "autonomous",
        },
      }),
      "Behebe die Addition",
    ],
  );
  const stages = await persistGraph({
    runId,
    graph: new CodingArm().buildWorkflow(),
  });
  await db.raw(
    `update osirus.run_stages set status = 'completed', completed_at = now()
      where run_id = $1
        and ordinal < (select ordinal from osirus.run_stages where id = $2)`,
    [runId, stages.get("answer")],
  );
  const driver = new NoGithubDriver();
  const store = new DbWorkspaceStore(tenant.userId);
  const { session } = await WorkspaceSession.open({
    driver,
    store,
    runId,
    fixture: FILES(options.test),
    install: false,
  });
  cleanups.push(() => session.destroy());
  await session.workspace.exec("git", ["init", "-q", "--bare", "remote.git"], {
    cwd: ".",
  });
  session.record.repository = options.repository ?? REPOSITORY;
  await store.save(session.record);

  const prompts: string[] = [];
  const turns = [...options.turns];
  holder.outfit = (context) => {
    context.state.workspace ??= { status: "ready" };
    return {
      ...context,
      runtime: {
        ...context.runtime,
        provider: {
          modelId: () => "test/model",
          structured: async (request: {
            messages: Array<{ content: string }>;
            validate: (raw: unknown) => unknown;
          }) => {
            const prompt = request.messages.map((m) => m.content).join("\n");
            prompts.push(prompt);
            const turn = turns.shift();
            if (!turn) throw new Error("the model was asked once too often");
            if (turn instanceof Error) throw turn;
            return {
              value: request.validate(
                typeof turn === "function" ? turn(prompt) : turn,
              ),
              usage: {},
            };
          },
          complete: async () => {
            throw new Error("no plain answer expected");
          },
        },
        stores: {
          ...context.runtime.stores,
          sandbox: () => driver,
          workspace: () => store,
        },
      } as unknown as ArmRuntime,
    };
  };

  const slice = (signal = new AbortController().signal, maxStages = 1) =>
    driveSlices({
      runId,
      workerId: "test:slice",
      deadlineAt: Date.now() + 240_000,
      signal,
      identity: identity(),
      maxStages,
    });
  const answer = stages.get("answer")!;
  const stageStatus = async (id: string) =>
    (
      await db.raw<{ status: string }>(
        "select status from osirus.run_stages where id = $1",
        [id],
      )
    )[0]!.status;
  return {
    runId,
    prompts,
    session,
    slice,
    stages,
    /** One slice the provider refuses: how long the run waits, and the slices
     * its work has used. The wait is over when this returns. */
    refused: async () => {
      await slice();
      const [stage] = await db.raw<{ seconds: string; slice_count: number }>(
        `select extract(epoch from (runnable_after - now())) as seconds,
                slice_count
           from osirus.run_stages where id = $1 and status = 'blocked'`,
        [answer],
      );
      await db.raw(
        "update osirus.run_stages set runnable_after = null where id = $1",
        [answer],
      );
      return {
        minutes: Math.ceil(Number(stage!.seconds) / 60),
        slices: stage!.slice_count,
      };
    },
    /** Slices until the work is answered for. */
    work: async () => {
      for (let count = 0; count < 12; count += 1) {
        await slice();
        if (/completed|failed|waiting/.test(await stageStatus(answer))) break;
      }
      return stageStatus(answer);
    },
    /** The rest of the run, as polls drive it. */
    finish: async () => {
      for (let count = 0; count < 6; count += 1) await slice();
      return finalizeRun({ identity: identity(), runId });
    },
    messages: async () =>
      (
        await db.raw<{ content: string }>(
          "select content from osirus.messages where run_id = $1 order by created_at, id",
          [runId],
        )
      ).map((row) => row.content),
    activities: async () =>
      (
        await db.raw<{ summary: string }>(
          "select summary from osirus.run_events where run_id = $1 order by sequence",
          [runId],
        )
      ).map((row) => row.summary),
    testRuns: async () =>
      (await store.load(runId))!.commandLog.filter((entry) =>
        entry.command.startsWith("npm"),
      ).length,
  };
}

const replace = (search: string, replacement: string): AgentDecision => ({
  action: "USE_TOOL",
  summary: `${search} wird ${replacement}`,
  toolId: "workspace.replace",
  toolInput: { path: "src/add.js", search, replacement },
});
const respond = (answer: string): AgentDecision => ({
  action: "RESPOND",
  summary: "Fertig",
  answer,
});
const reportOf = (messages: string[]) =>
  messages.filter((text) => text.startsWith("### Abschlussbericht"));

describe("an autonomous Code run that says it is done", () => {
  it("runs the repository's checks, repairs what is red and opens the pull request", async () => {
    // Arrange: the first edit is wrong, the repair is right.
    const run = await codeRun({
      turns: [
        replace("a - b", "a * b"),
        respond("Die Addition stimmt jetzt."),
        replace("a * b", "a + b"),
        respond("Die Addition stimmt jetzt wirklich."),
      ],
    });

    // Act
    const answered = await run.work();
    const completion = await run.finish();

    // Assert
    expect(answered).toBe("completed");
    // The task is Osirus's own word; only the output is quoted as data.
    const [rules, data] = run.prompts[2]!.split("Objective:\n");
    expect(rules).toContain("Nicht bestanden: Tests (`npm run test`)");
    expect(rules).toContain("Das ist Reparatur 1 von 3.");
    expect(data).toContain("6 !== 5");
    expect(github.opened).toHaveLength(1);
    expect(github.opened[0]).toMatchObject({ title: "Behebe die Addition" });
    expect(github.opened[0]!.draft).toBeUndefined();
    expect(completion.status).toBe("completed");
    const messages = await run.messages();
    expect(messages[0]).toBe(
      `Die Addition stimmt jetzt wirklich.\n\nPull Request: ${REPOSITORY}/pull/7`,
    );
    expect(messages.slice(1)).toEqual([
      [
        "### Abschlussbericht",
        "",
        "- **Geändert:** 1 Datei: `src/add.js`",
        "- **Geprüft:** bestanden: Tests (`npm run test`)",
        "- **Offen:** nichts",
        `- **Pull Request:** ${REPOSITORY}/pull/7`,
      ].join("\n"),
    ]);
    expect(await run.activities()).toEqual(
      expect.arrayContaining([
        "Selbstprüfung: Tests nicht bestanden",
        "Selbstprüfung: Tests bestanden",
      ]),
    );
  });

  it("does not run the checks again on the work it already checked", async () => {
    const run = await codeRun({
      turns: [replace("a - b", "a + b"), respond("Fertig.")],
    });

    await run.work();
    await run.finish();

    expect(await run.testRuns()).toBe(1);
  });

  it("stops after three repairs and hands over a draft that says what is red", async () => {
    // Arrange: every repair is another wrong answer.
    const run = await codeRun({
      turns: [
        replace("a - b", "a * b"),
        respond("Versuch 1"),
        replace("a * b", "a / b"),
        respond("Versuch 2"),
        replace("a / b", "a % b"),
        respond("Versuch 3"),
        replace("a % b", "b - a"),
        respond("Mehr kann ich nicht tun."),
      ],
    });

    // Act
    const answered = await run.work();
    await run.finish();

    // Assert
    expect(answered).toBe("completed");
    expect(run.prompts).toHaveLength(8);
    expect(github.opened).toHaveLength(1);
    expect(github.opened[0]!.draft).toBe(true);
    expect(github.opened[0]!.body).toContain(
      "**Noch offen**\n\n- Tests auch nach 3 Reparaturen nicht bestanden (`npm run test`).",
    );
    const [report] = reportOf(await run.messages());
    expect(report).toContain("nicht bestanden: Tests (`npm run test`)");
    expect(report).toContain(
      "**Offen:** Tests auch nach 3 Reparaturen nicht bestanden",
    );
    expect(report).toContain(`${REPOSITORY}/pull/7 (Entwurf)`);
  });

  it("asks for no second repair when the agent changed nothing for the first", async () => {
    const run = await codeRun({
      turns: [
        replace("a - b", "a * b"),
        respond("Fertig."),
        respond("Der Test war schon vorher rot."),
      ],
    });

    await run.work();

    expect(run.prompts).toHaveLength(3);
    expect(await run.testRuns()).toBe(1);
    expect(github.opened[0]).toMatchObject({ draft: true });
  });

  it("holds the red checks out to an agent that stopped before it changed anything", async () => {
    // Arrange: it saw the test fail and called that its answer.
    const run = await codeRun({
      turns: [
        respond("Der Test schlägt fehl."),
        replace("a - b", "a + b"),
        respond("Die Addition stimmt jetzt."),
      ],
    });

    // Act
    const answered = await run.work();
    await run.finish();

    // Assert
    expect(answered).toBe("completed");
    const [rules, data] = run.prompts[1]!.split("Objective:\n");
    expect(rules).toContain("Du hast noch keine Datei geändert");
    expect(rules).toContain("Tests (`npm run test`)");
    expect(rules).not.toContain("Reparatur");
    expect(data).toContain("-1 !== 5");
    expect(github.opened).toHaveLength(1);
    expect(github.opened[0]!.draft).toBeUndefined();
    expect((await run.messages())[0]).toContain("Die Addition stimmt jetzt.");
    expect(await run.activities()).toEqual(
      expect.arrayContaining([
        "Selbstprüfung: noch nichts geändert, Tests nicht bestanden",
        "Selbstprüfung: Tests bestanden",
      ]),
    );
  });

  it("asks once about a question, and leaves its answer as it is", async () => {
    const run = await codeRun({
      turns: [
        respond("In src/add.js."),
        respond("add liegt in src/add.js. Der Test dazu ist rot."),
      ],
    });

    await run.work();
    await run.finish();

    expect(run.prompts).toHaveLength(2);
    expect(await run.testRuns()).toBe(1);
    expect(github.opened).toEqual([]);
    expect(await run.messages()).toEqual([
      "add liegt in src/add.js. Der Test dazu ist rot.",
    ]);
  });

  it("asks nothing about a question while the checks are green", async () => {
    const run = await codeRun({
      turns: [respond("add liegt in src/add.js.")],
      test: "node --version",
    });

    await run.work();
    await run.finish();

    expect(await run.testRuns()).toBe(1);
    expect(github.opened).toEqual([]);
    expect(await run.messages()).toEqual(["add liegt in src/add.js."]);
  });

  it("asks for no repair of what no change to the code repairs", async () => {
    // Arrange: the test tool is not installed here.
    const run = await codeRun({
      turns: [replace("a - b", "a + b"), respond("Fertig.")],
      test: "no-such-test-tool --all",
    });

    await run.work();
    await run.finish();

    expect(run.prompts).toHaveLength(2);
    expect(github.opened[0]!.body).toContain(
      "Tests ließ sich hier nicht prüfen (`npm run test`)",
    );
  });

  it("asks for no repair the run has no time left for", async () => {
    const run = await codeRun({ turns: [] });
    await run.session.workspace.replace("src/add.js", "a - b", "a * b");
    const state: Record<string, unknown> = {};

    const repair = await selfCheck({
      session: run.session,
      state,
      stageId: "stage",
      edits: 1,
      workUntil: Date.now() + 60_000,
      signal: new AbortController().signal,
      report: async () => undefined,
    });

    expect(repair).toBeNull();
    expect(state.selfCheck).toMatchObject({ status: "failed", repairs: 0 });
  });

  it("waits out a busy model provider, says so once and finishes its work", async () => {
    // Arrange: refused three times in a row before the work begins.
    const run = await codeRun({
      turns: [
        BUSY,
        BUSY,
        BUSY,
        replace("a - b", "a + b"),
        respond("Die Addition stimmt jetzt."),
      ],
    });
    await run.slice(); // opens the workspace

    // Act
    const waits = [];
    for (let refusal = 0; refusal < 3; refusal += 1)
      waits.push(await run.refused());
    await run.work();
    await run.finish();

    // Assert: the waits took no slice of the work's, only the work did.
    expect(waits).toEqual([
      { minutes: 1, slices: 0 },
      { minutes: 2, slices: 0 },
      { minutes: 4, slices: 0 },
    ]);
    expect(
      (await run.activities()).filter((line) => /Modellanbieter/.test(line)),
    ).toEqual([
      "Der Modellanbieter ist ausgelastet. Der Lauf wartet und geht in etwa einer Minute von selbst weiter.",
    ]);
    expect(github.opened).toHaveLength(1);
    expect((await run.messages()).at(-1)).toContain("### Abschlussbericht");
  });

  it("waits a minute again when it got something done between two refusals", async () => {
    // Arrange: a provider that lets a call through now and then.
    const run = await codeRun({
      turns: [
        BUSY,
        BUSY,
        replace("a - b", "a + b"),
        BUSY,
        respond("Die Addition stimmt jetzt."),
      ],
    });
    await run.slice(); // opens the workspace

    // Act
    const waits = [];
    for (let refusal = 0; refusal < 3; refusal += 1)
      waits.push(await run.refused());

    // Assert: the last slice did work, so it counts as one.
    expect(waits).toEqual([
      { minutes: 1, slices: 0 },
      { minutes: 2, slices: 0 },
      { minutes: 1, slices: 1 },
    ]);
  });

  it("goes on with the same check when the slice ends in the middle of it", async () => {
    // Arrange: a check that is still running when the slice's time is up.
    const run = await codeRun({
      turns: [replace("a - b", "a + b"), respond("Fertig.")],
      test: "sleep 2 && node --test",
    });
    const slice = new AbortController();
    const cut = setInterval(async () => {
      const [row] = await db.raw<{ running: boolean }>(
        `select exists (select 1 from osirus.run_events
           where run_id = $1 and type = 'agent.step' and summary = 'Fertig') as running`,
        [run.runId],
      );
      if (!row?.running) return;
      clearInterval(cut);
      setTimeout(() => slice.abort(new Error("background_budget")), 700);
    }, 50);

    // Act
    await run.slice(slice.signal);
    const between = github.opened.length;
    const answered = await run.work();

    // Assert: the model is not asked again, and the checks ran once.
    expect(between).toBe(0);
    expect(answered).toBe("completed");
    expect(run.prompts).toHaveLength(2);
    expect(await run.testRuns()).toBe(1);
    expect(github.opened).toHaveLength(1);
  });

  it("says why there is no pull request when GitHub refuses it", async () => {
    github.refuse = Response.json(
      { message: "Resource not accessible by integration" },
      { status: 403 },
    );
    const run = await codeRun({
      turns: [replace("a - b", "a + b"), respond("Fertig.")],
    });

    await run.work();
    await run.finish();

    const [report] = reportOf(await run.messages());
    expect(report).toContain(
      "**Pull Request:** nicht geöffnet. GitHub hat das Öffnen abgelehnt. Prüfe, ob Osirus in diesem Repository Pull Requests öffnen darf.",
    );
  });
});

describe("a Code run that asks before it acts", () => {
  it("works as before: no self-check, no pull request of its own, no report", async () => {
    const run = await codeRun({
      permission: "ask",
      turns: [respond("Hier ist mein Vorschlag.")],
    });
    await run.session.workspace.replace("src/add.js", "a - b", "a * b");

    await run.work();
    await run.finish();

    expect(run.prompts[0]).not.toContain("Arbeite selbstständig");
    expect(github.opened).toEqual([]);
    expect(await run.messages()).toEqual(["Hier ist mein Vorschlag."]);
  });
});

describe("an autonomous Code run that does not get to the end", () => {
  const settled = async (runId: string) =>
    (
      await db.raw<{ status: string }>(
        "select status from osirus.runs where id = $1",
        [runId],
      )
    )[0]!.status;

  it("says why it failed and what is there", async () => {
    // Arrange: the work is done in part, then the stage dies.
    const run = await codeRun({ turns: [] });
    await run.session.workspace.replace("src/add.js", "a - b", "a + b");
    await run.session.refresh();
    await db.raw(
      "update osirus.run_stages set status = 'failed' where id = $1",
      [run.stages.get("answer")],
    );
    await db.raw(
      `insert into osirus.run_attempts (run_id, stage_id, attempt_number, worker_kind, status, failure_class, last_error)
       values ($1, $2, 1, 'test', 'failed', 'model_too_slow', 'No answer')`,
      [run.runId, run.stages.get("answer")],
    );

    // Act: two workers find it over.
    await finalizeRun({ identity: identity(), runId: run.runId });
    await finalizeRun({ identity: identity(), runId: run.runId });

    // Assert
    expect(await settled(run.runId)).toBe("failed");
    expect(await run.messages()).toEqual([
      [
        "### Abschlussbericht: nicht fertig geworden",
        "",
        "Das Modell hat mehrmals hintereinander minutenlang nicht geantwortet. Starte die Aufgabe mit einem anderen Modell noch einmal.",
        "",
        "- **Geändert:** 1 Datei: `src/add.js`",
        "- **Geprüft:** Nicht geprüft.",
        "- **Pull Request:** nicht geöffnet. Der Lauf endete vorher; die Änderungen siehst du unter „Änderungen“.",
      ].join("\n"),
    ]);
  });

  it("says what is there when the person stops it", async () => {
    const run = await codeRun({ turns: [] });
    const repository = new RuntimeRepository(tenant.userId);
    await repository.requestCancellation(run.runId);

    const closed = await settleCancellation(repository, run.runId);
    const again = await settleCancellation(repository, run.runId);

    expect([closed, again]).toEqual([true, false]);
    expect(await settled(run.runId)).toBe("cancelled");
    expect(await run.messages()).toEqual([
      "### Abschlussbericht: gestoppt\n\n- **Geändert:** nichts",
    ]);
  });
});
