import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
import type { SandboxDriver } from "../src/lib/sandbox/driver";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";

// A cloud agent at work, from its start to a follow-up: its computer is
// deleted with every run, and the next one goes on where it stopped.
//
// The real start, coding arm, worker, schema and git. Scripted are the
// model's decisions and GitHub: a bare repository on this machine, and its
// API for pull requests.

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  outfit: null as null | ((context: ArmStageContext) => ArmStageContext),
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
vi.mock("../src/lib/coding/grant-check", () => ({
  verifyCodingSelection: async () => ({ ok: true }),
}));

const { CodingArm } = await import("../src/lib/arms/coding");
const { DbWorkspaceStore } = await import("../src/lib/coding/db-store");
const { releaseSettledWorkspaces } = await import("../src/lib/coding/release");
const { persistGraph } = await import("../src/lib/runtime/dispatch");
const { driveSlices, finalizeRun } = await import("../src/lib/runtime/worker");
const { LocalWorkspaceDriver } = await import("../src/lib/sandbox/local");
const { startCloudAgent, continueCloudAgent } =
  await import("../src/lib/cloud-agents/start");
const { cloudAgentDetail } = await import("../src/lib/cloud-agents/detail");
const { loadCloudAgentFile } = await import("../src/lib/cloud-agents/store");

// Each run opens a real folder and runs real git in it.
vi.setConfig({ testTimeout: 60_000 });

const REPOSITORY = "https://github.com/acme/shop";
const PULL = `${REPOSITORY}/pull/7`;

let db: TestDatabase;
let tenant: TestIdentity;
let remote: string;
let removed: string[];

/** The local driver, with GitHub's repository on this machine. */
class CloudDriver implements SandboxDriver {
  readonly id = "vercel";
  private readonly local = new LocalWorkspaceDriver();
  availability() {
    return { configured: true as const, driver: this.id, reason: "test" };
  }
  async create(input: Parameters<SandboxDriver["create"]>[0]) {
    const handle = await this.local.create(input);
    await handle.writeFiles([
      {
        path: ".gitconfig",
        content: `[url "file://${remote}"]\n\tinsteadOf = ${REPOSITORY}.git\n`,
      },
    ]);
    return handle;
  }
  reattach(name: string) {
    return this.local.reattach(name);
  }
  async remove(name: string) {
    await (await this.local.reattach(name))?.destroy?.();
    removed.push(name);
    return true;
  }
}
const driver = new CloudDriver();

/** GitHub: which pull requests were asked for, and whether ours is open. */
const github = { opened: [] as Array<{ head: string }>, state: "open" };

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function seedRemote() {
  const root = mkdtempSync(join(tmpdir(), "osirus-remote-"));
  const work = join(root, "work");
  for (const [path, content] of Object.entries({
    "package.json": '{ "name": "shop", "private": true }\n',
    "src/add.js": "export const add = (a, b) => a - b;\n",
    "README.md": "# Shop\n",
  })) {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), content);
  }
  git(work, "init", "-q", "-b", "main");
  git(work, "add", "-A");
  git(
    work,
    "-c",
    "user.name=Ada",
    "-c",
    "user.email=ada@example.test",
    "commit",
    "-qm",
    "start",
  );
  git(root, "clone", "-q", "--bare", work, "shop.git");
  return { root, bare: join(root, "shop.git"), work };
}

let seeded: ReturnType<typeof seedRemote>;

beforeEach(async () => {
  tenant = await db.seedTenant("cloud-run");
  await db.raw(
    `insert into osirus.billing_subscriptions
       (stripe_subscription_id, user_id, stripe_customer_id, plan, status)
     values ($1, $2, $3, 'pro', 'active')`,
    [`sub_${tenant.userId}`, tenant.userId, `cus_${tenant.userId}`],
  );
  seeded = seedRemote();
  remote = seeded.bare;
  removed = [];
  github.opened = [];
  github.state = "open";
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(String(url));
    if (pathname === "/repos/acme/shop/pulls" && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { head: string };
      // GitHub has one pull request per branch.
      if (github.opened.some((pull) => pull.head === body.head))
        return Response.json(
          { message: "A pull request already exists" },
          { status: 422 },
        );
      github.opened.push(body);
      return Response.json({ html_url: PULL, number: 7 }, { status: 201 });
    }
    if (pathname === "/repos/acme/shop/pulls")
      return Response.json([{ html_url: PULL, number: 7 }]);
    if (pathname === "/repos/acme/shop/pulls/7")
      return Response.json({
        state: github.state,
        head: { ref: github.opened[0]?.head },
      });
    throw new Error(`unexpected request: ${url}`);
  });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  holder.outfit = null;
  rmSync(seeded.root, { recursive: true, force: true });
  const left = await db.raw<{ handle: string }>(
    "select handle from osirus.coding_workspaces where status <> 'destroyed'",
  );
  for (const { handle } of left) await driver.remove(handle);
  await db.raw("update osirus.coding_workspaces set status = 'destroyed'");
});

const tool = (
  toolId: string,
  toolInput: Record<string, unknown>,
): AgentDecision => ({
  action: "USE_TOOL",
  summary: toolId,
  toolId,
  toolInput,
});
const write = (path: string, content: string) =>
  tool("workspace.write", { path, content });
const replace = (search: string, replacement: string) =>
  tool("workspace.replace", { path: "src/add.js", search, replacement });
const say = (answer: string): AgentDecision => ({
  action: "RESPOND",
  summary: "Fertig",
  answer,
});

const user = { email: "cloud@example.test" };
type Permission = "ask" | "accept-edits" | "autonomous";

const start = (
  goal: string,
  repository: { url: string; branch: string } | null = null,
  permission: Permission = "autonomous",
) =>
  startCloudAgent({
    identity: tenant,
    user,
    requestId: crypto.randomUUID(),
    goal,
    repository,
    settings: { permission, model: null, effort: "mittel" },
  });
const goOn = (cloudAgentId: string, text: string, permission?: Permission) =>
  continueCloudAgent({
    identity: tenant,
    user,
    cloudAgentId,
    requestId: crypto.randomUUID(),
    text,
    ...(permission ? { settings: { permission } } : {}),
  });

/** The run the agent just started, with its stages and the model's script. */
async function atWork(
  started: Awaited<ReturnType<typeof start>>,
  turns: AgentDecision[],
) {
  if (!started.ok) throw new Error(started.message);
  const { cloudAgentId } = started;
  const [{ run_id: runId } = { run_id: "" }] = await db.raw<{ run_id: string }>(
    "select run_id from osirus.cloud_agents where id = $1::uuid",
    [cloudAgentId],
  );
  await persistGraph({ runId, graph: new CodingArm().buildWorkflow() });
  await db.raw("update osirus.runs set status = 'running' where id = $1", [
    runId,
  ]);
  const prompts: string[] = [];
  const left = [...turns];
  const store = new DbWorkspaceStore(tenant.userId);
  holder.outfit = (context) =>
    ({
      ...context,
      runtime: {
        ...context.runtime,
        provider: {
          modelId: () => "test/model",
          structured: async (request: {
            messages: Array<{ content: string }>;
            validate: (raw: unknown) => unknown;
          }) => {
            prompts.push(request.messages.map((m) => m.content).join("\n"));
            const turn = left.shift();
            if (!turn) throw new Error("the model was asked once too often");
            return { value: request.validate(turn), usage: {} };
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
    }) as ArmStageContext;
  const slices = (count: number) =>
    driveSlices({
      runId,
      workerId: "test:slice",
      deadlineAt: Date.now() + 240_000,
      signal: new AbortController().signal,
      identity: tenant,
      maxStages: count,
    });
  return {
    cloudAgentId,
    runId,
    prompts,
    /** Drive it until its computer is open, and no further. */
    open: async () => {
      for (let count = 0; count < 10; count += 1) {
        await slices(1);
        if (await store.load(runId)) return;
      }
      throw new Error("the computer did not open");
    },
    slices,
    /** Drive it to its end, as a worker does. */
    finish: async () => {
      for (let count = 0; count < 12; count += 1) await slices(1);
      return finalizeRun({ identity: tenant, runId });
    },
    /** The files on its computer right now. */
    folder: async () => {
      const record = await store.load(runId);
      return (await driver.reattach(record!.handle))!;
    },
    activities: async () =>
      (
        await db.raw<{ summary: string }>(
          "select summary from osirus.run_events where run_id = $1 order by sequence",
          [runId],
        )
      ).map((row) => row.summary),
  };
}

const release = (runId: string) => releaseSettledWorkspaces({ driver, runId });
const shown = async (cloudAgentId: string) =>
  (await cloudAgentDetail(tenant, cloudAgentId))!;
const contentOf = async (cloudAgentId: string, path: string) => {
  const { files } = await shown(cloudAgentId);
  const file = files.find((item) => item.path === path);
  return file
    ? (await loadCloudAgentFile(
        tenant,
        cloudAgentId,
        file.id,
      ))!.content.toString()
    : null;
};

describe("a cloud agent on a computer of its own", () => {
  it("works in an empty folder with the rules for it, and its files are kept", async () => {
    // Arrange
    const run = await atWork(await start("Schreib einen Bericht über Miete."), [
      write("bericht.md", "# Miete\n"),
      say("Der Bericht steht in bericht.md."),
    ]);

    // Act
    const completion = await run.finish();
    await release(run.runId);

    // Assert
    expect(completion.status).toBe("completed");
    expect(run.prompts[0]).toContain("auf einem eigenen Computer");
    expect(run.prompts[0]).toContain("research.search");
    expect(run.prompts[0]).toContain("Arbeite selbstständig");
    const agent = await shown(run.cloudAgentId);
    expect(agent).toMatchObject({ status: "done", pullRequest: null });
    expect(agent.files).toMatchObject([
      { path: "bericht.md", mediaType: "text/markdown", bytes: 8 },
    ]);
    expect(await contentOf(run.cloudAgentId, "bericht.md")).toBe("# Miete\n");
    // The agent's own words are the report: no list of files and repository
    // checks under it.
    expect(agent.messages.map((message) => message.content)).toEqual([
      "Schreib einen Bericht über Miete.",
      "Der Bericht steht in bericht.md.",
    ]);
    const activities = await run.activities();
    expect(activities).toEqual(
      expect.arrayContaining([
        "Computer bereit",
        "Keine Prüfungen hinterlegt",
        "1 Datei aufbewahrt",
      ]),
    );
    expect(activities.join()).not.toMatch(/Das Repository/);
    expect(removed).toHaveLength(1);
  });

  it("is asked for the file it names when its folder is empty", async () => {
    // Arrange: it wrote the file elsewhere, or only said so.
    const run = await atWork(await start("Schreib die Quadrate auf."), [
      say("Die Datei quadrate.csv ist fertig."),
      write("quadrate.csv", "20,400\n"),
      say("Die Quadrate stehen in quadrate.csv."),
    ]);

    // Act
    const completion = await run.finish();
    await release(run.runId);

    // Assert
    expect(completion.status).toBe("completed");
    expect(run.prompts[1]).toContain(
      "Du hast quadrate.csv genannt, aber im aktuellen Ordner liegt diese Datei nicht",
    );
    const agent = await shown(run.cloudAgentId);
    expect(agent.files.map((file) => file.path)).toEqual(["quadrate.csv"]);
    expect(agent.messages.at(-1)?.content).toBe(
      "Die Quadrate stehen in quadrate.csv.",
    );
  });

  it("is asked for the result when only its script is there", async () => {
    // Production 2026-12-25: "Das Skript wurde angelegt. Die Ausführung ...
    // konnte nicht bestätigt werden", and the agent counted as done.
    const run = await atWork(await start("Schreib die Quadrate auf."), [
      write("quadrate.py", "print('zahl,quadrat')\n"),
      say("quadrate.py ist da; quadrate.csv entsteht beim Ausführen."),
      write("quadrate.csv", "20,400\n"),
      say("Die Quadrate stehen in quadrate.csv, gerechnet mit quadrate.py."),
    ]);

    await run.finish();
    await release(run.runId);

    expect(run.prompts).toHaveLength(4);
    expect(run.prompts[2]).toContain("Du hast quadrate.csv genannt");
    expect(
      (await shown(run.cloudAgentId)).files.map((file) => file.path),
    ).toEqual(["quadrate.csv", "quadrate.py"]);
  });

  it("is asked for it once, and never for an answer that names none", async () => {
    const promised = await atWork(await start("Schreib etwas auf."), [
      say("Es steht in notiz.md."),
      say("Es gibt keine Datei; hier ist die Antwort."),
    ]);
    await promised.finish();
    await release(promised.runId);
    const answered = await atWork(await start("Was ist ein Quadrat?"), [
      say("Eine Zahl mal sich selbst, siehe https://example.com/quadrat.html."),
    ]);
    await answered.finish();

    expect(promised.prompts).toHaveLength(2);
    expect(answered.prompts).toHaveLength(1);
    expect((await shown(answered.cloudAgentId)).status).toBe("done");
  });

  it("goes on without a person when it was told to work alone", async () => {
    // Production 2026-12-25: an autonomous run stood still for its own
    // request, whose text said that no approval was needed.
    const asks: AgentDecision = {
      action: "REQUEST_APPROVAL",
      summary: "Für die Änderung ist keine Freigabe erforderlich.",
      approval: { action: "Datei schreiben", risk: "low" },
    };
    const work = () => [asks, write("notiz.md", "x\n"), say("Fertig.")];

    const alone = await atWork(await start("Schreib eine Notiz."), work());
    const wentOn = await alone.finish();
    const asking = await atWork(
      await start("Schreib eine Notiz.", null, "accept-edits"),
      work(),
    );
    const stopped = await asking.finish();

    expect(wentOn.status).toBe("completed");
    expect(alone.prompts[1]).toContain("Du brauchst keine Freigabe");
    expect(stopped.status).toBe("waiting_for_approval");
    expect(asking.prompts).toHaveLength(1);
  });

  it("finds its files again when the person writes to it", async () => {
    // Arrange: the first run is over, its computer gone
    const first = await atWork(await start("Schreib einen Bericht."), [
      write("bericht.md", "# Miete\n"),
      write("daten/preise.csv", "stadt;preis\n"),
      say("Fertig."),
    ]);
    await first.finish();
    await release(first.runId);

    // Act: the next run changes one file and deletes the other
    const next = await atWork(
      await goOn(first.cloudAgentId, "Ergänze das Fazit."),
      [
        tool("workspace.read", { path: "bericht.md" }),
        write("bericht.md", "# Miete\n\nFazit: teuer.\n"),
        tool("workspace.delete", { path: "daten/preise.csv" }),
        say("Das Fazit steht."),
      ],
    );
    await next.finish();
    await release(next.runId);

    // Assert
    expect(next.prompts[1]).toContain("# Miete");
    const agent = await shown(first.cloudAgentId);
    expect(agent.files.map((file) => file.path)).toEqual(["bericht.md"]);
    expect(await contentOf(first.cloudAgentId, "bericht.md")).toBe(
      "# Miete\n\nFazit: teuer.\n",
    );
    expect(agent.messages.map((message) => message.content)).toEqual([
      "Schreib einen Bericht.",
      "Fertig.",
      "Ergänze das Fazit.",
      "Das Fazit steht.",
    ]);
  });

  it("keeps what it had made when it is stopped in the middle", async () => {
    // Arrange: stopped by the person after the first file
    const run = await atWork(await start("Schreib zwei Berichte."), []);
    await run.open();
    await (
      await run.folder()
    ).writeFiles([{ path: "repo/eins.md", content: "# Eins\n" }]);
    await db.raw(
      "update osirus.runs set status = 'cancelled', completed_at = now() where id = $1",
      [run.runId],
    );

    // Act
    await release(run.runId);

    // Assert
    expect(removed).toHaveLength(1);
    expect(await contentOf(run.cloudAgentId, "eins.md")).toBe("# Eins\n");
    const next = await atWork(await goOn(run.cloudAgentId, "Mach weiter."), []);
    await next.open();
    expect(await (await next.folder()).readFile("repo/eins.md")).toBe(
      "# Eins\n",
    );
  });

  it("does not answer without its computer when that will not open", async () => {
    const run = await atWork(await start("Rechne."), []);
    const broken = vi
      .spyOn(driver, "create")
      .mockRejectedValue(new Error("no capacity"));

    for (let attempt = 0; attempt < 12; attempt += 1) {
      await run.slices(1);
      await db.raw(
        "update osirus.run_stages set runnable_after = null where run_id = $1",
        [run.runId],
      );
    }
    const completion = await finalizeRun({
      identity: tenant,
      runId: run.runId,
    });
    broken.mockRestore();

    expect(completion.status).toBe("failed");
    expect(run.prompts).toEqual([]);
    expect((await shown(run.cloudAgentId)).status).toBe("failed");
  });
});

describe("a cloud agent in a repository", () => {
  const SHOP = { url: REPOSITORY, branch: "main" };

  it("keeps changes it did not deliver, and has them back in the next clone", async () => {
    // Arrange: a run that asks first and only changed a file
    const first = await atWork(
      await start("Behebe die Addition.", SHOP, "accept-edits"),
      [replace("a - b", "a + b"), say("Soll ich einen Pull Request öffnen?")],
    );
    await first.finish();
    await release(first.runId);
    const kept = await shown(first.cloudAgentId);

    // Act: a colleague changed another file meanwhile
    writeFileSync(join(seeded.work, "README.md"), "# Shop\n\nNeu.\n");
    git(
      seeded.work,
      "-c",
      "user.name=Bea",
      "-c",
      "user.email=bea@example.test",
      "commit",
      "-qam",
      "readme",
    );
    git(seeded.work, "push", "-q", remote, "main");
    const next = await atWork(await goOn(first.cloudAgentId, "Ja, bitte."), []);
    await next.open();

    // Assert
    expect(kept.files).toMatchObject([
      { path: "aenderungen.patch", changes: true },
      { path: "src/add.js", changes: false },
    ]);
    const folder = await next.folder();
    expect(await folder.readFile("repo/src/add.js")).toBe(
      "export const add = (a, b) => a + b;\n",
    );
    expect(await folder.readFile("repo/README.md")).toBe("# Shop\n\nNeu.\n");
    expect(await next.activities()).toContain(
      "Die bisherigen Änderungen sind wieder da",
    );
  });

  it("is told where its earlier changes and a colleague's touched the same line", async () => {
    // Arrange
    const first = await atWork(
      await start("Behebe die Addition.", SHOP, "accept-edits"),
      [replace("a - b", "a + b"), say("Soll ich einen Pull Request öffnen?")],
    );
    await first.finish();
    await release(first.runId);
    writeFileSync(
      join(seeded.work, "src/add.js"),
      "export const add = (a, b) => b - a;\n",
    );
    git(
      seeded.work,
      "-c",
      "user.name=Bea",
      "-c",
      "user.email=bea@example.test",
      "commit",
      "-qam",
      "add",
    );
    git(seeded.work, "push", "-q", remote, "main");

    // Act
    const next = await atWork(await goOn(first.cloudAgentId, "Ja, bitte."), [
      say("Ich löse den Konflikt."),
    ]);
    await next.finish();

    // Assert
    expect(next.prompts[0]).toContain("gab es Konflikte in: src/add.js");
  });

  it("keeps nothing of earlier changes a follow-up has taken back", async () => {
    // Arrange
    const first = await atWork(
      await start("Behebe die Addition.", SHOP, "accept-edits"),
      [replace("a - b", "a + b"), say("Erledigt.")],
    );
    await first.finish();
    await release(first.runId);

    // Act
    const next = await atWork(
      await goOn(first.cloudAgentId, "Mach das wieder rückgängig."),
      [replace("a + b", "a - b"), say("Es ist wieder wie vorher.")],
    );
    await next.finish();
    await release(next.runId);

    // Assert
    expect((await shown(first.cloudAgentId)).files).toEqual([]);
  });

  it("opens a pull request on its own, and a follow-up goes onto the same one", async () => {
    // Arrange: it works through and delivers
    const first = await atWork(await start("Behebe die Addition.", SHOP), [
      replace("a - b", "a + b"),
      say("Die Addition stimmt."),
    ]);
    await first.finish();
    await release(first.runId);
    const delivered = await shown(first.cloudAgentId);
    const branch = github.opened[0]!.head;

    // Act
    const next = await atWork(
      await goOn(first.cloudAgentId, "Schreib noch eine Zeile in die README."),
      [write("README.md", "# Shop\n\nAddiert.\n"), say("Steht drin.")],
    );
    await next.finish();
    await release(next.runId);

    // Assert
    expect(delivered.pullRequest).toBe(PULL);
    // The pull request has the work: nothing to keep beside it.
    expect(delivered.files).toEqual([]);
    expect(next.prompts[0]).toContain(`${PULL} ist noch offen`);
    expect(github.opened).toHaveLength(1);
    expect(git(remote, "show", `${branch}:README.md`)).toContain("Addiert.");
    expect(git(remote, "show", `${branch}:src/add.js`)).toContain("a + b");
    expect(git(remote, "show", "main:README.md")).toBe("# Shop");
    expect((await shown(first.cloudAgentId)).pullRequest).toBe(PULL);
  });

  it("starts from the chosen branch again once its pull request is merged", async () => {
    // Arrange
    const first = await atWork(await start("Behebe die Addition.", SHOP), [
      replace("a - b", "a + b"),
      say("Die Addition stimmt."),
    ]);
    await first.finish();
    await release(first.runId);
    github.state = "closed";

    // Act
    const next = await atWork(await goOn(first.cloudAgentId, "Weiter."), []);
    await next.open();

    // Assert
    const [record] = await db.raw<{ branch: string }>(
      "select branch from osirus.coding_workspaces where run_id = $1",
      [next.runId],
    );
    expect(record!.branch).toBe("main");
  });
});

describe("a Code run that is no cloud agent's", () => {
  it("leaves nothing behind", async () => {
    // Arrange: the same project, started in the Code tab
    const run = await atWork(
      await start(
        "Schreib eine Notiz.",
        { url: "osirus:demo", branch: "main" },
        "accept-edits",
      ),
      [write("notiz.md", "x"), say("Fertig.")],
    );
    await db.raw("update osirus.cloud_agents set session_id = null");

    // Act
    await run.finish();
    await release(run.runId);

    // Assert
    const [files] = await db.raw<{ count: number }>(
      "select count(*)::int as count from osirus.cloud_agent_files where run_id = $1",
      [run.runId],
    );
    expect(files!.count).toBe(0);
    expect(removed).toHaveLength(1);
  });
});
