import { afterEach, describe, expect, it } from "vitest";
import { CodingArm } from "../src/lib/arms/coding";
import type { ArmStageContext } from "../src/lib/arms/types";
import { DEMO_REPOSITORY } from "../src/lib/coding/demo-project";
import { WorkspaceSession } from "../src/lib/coding/session";
import { MemoryWorkspaceStore } from "../src/lib/coding/store";
import type {
  CommandResult,
  SandboxDriver,
  SandboxHandle,
} from "../src/lib/sandbox/driver";
import { LocalWorkspaceDriver } from "../src/lib/sandbox/local";

// Opening a Code workspace the way Vercel's sandbox runs it.
//
// The local driver reports a command in a missing folder as a failed
// command; Vercel refuses to start it and throws. Live 2026-12-07 every
// demo-project run failed on exactly that ("chdir repo: no such file or
// directory") while the local tests stayed green, and the run then answered
// without a workspace and showed "Fertig".

type Gate = (input: { cmd: string; args: string[] }) => CommandResult | null;

const refused = (stderr: string): CommandResult => ({
  command: "git init",
  exitCode: 128,
  stdout: "",
  stderr,
  durationMs: 1,
});

/** The local driver, strict about the working folder as Vercel is. */
class VercelLikeDriver implements SandboxDriver {
  readonly id = "vercel-like";
  private readonly local = new LocalWorkspaceDriver();
  constructor(private readonly gate: Gate = () => null) {}

  availability() {
    return { configured: true as const, driver: this.id, reason: "test" };
  }

  async create(input: Parameters<SandboxDriver["create"]>[0]) {
    return this.strict(await this.local.create(input));
  }

  async reattach(name: string) {
    const handle = await this.local.reattach(name);
    return handle && this.strict(handle);
  }

  private strict(handle: SandboxHandle): SandboxHandle {
    const gate = this.gate;
    const inside = handle as unknown as {
      resolveInside(path: string, options: { mustExist: boolean }): unknown;
    };
    return new Proxy(handle, {
      get(target, property, receiver) {
        if (property === "runCommand")
          return async (input: Parameters<SandboxHandle["runCommand"]>[0]) => {
            const cwd = input.cwd ?? ".";
            try {
              await inside.resolveInside(cwd, { mustExist: true });
            } catch {
              throw new Error(
                `failed to start process: chdir ${cwd}: no such file or directory`,
              );
            }
            return (
              gate({ cmd: input.cmd, args: input.args ?? [] }) ??
              target.runCommand(input)
            );
          };
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }
}

const FILES = [
  {
    path: "package.json",
    content: '{ "name": "demo", "private": true }\n',
  },
  { path: "src/index.js", content: "export const one = 1;\n" },
];

const failingInit: Gate = ({ cmd, args }) =>
  cmd === "git" && args.includes("init")
    ? refused("fatal: cannot mkdir repo")
    : null;

const sessions: WorkspaceSession[] = [];
const leftovers: Array<{
  driver: SandboxDriver;
  store: MemoryWorkspaceStore;
  runId: string;
}> = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.destroy();
  for (const { driver, store, runId } of leftovers.splice(0)) {
    const record = await store.load(runId);
    const handle = record && (await driver.reattach?.(record.handle));
    await handle?.destroy?.();
  }
});

function openDemo(
  driver: SandboxDriver,
  store: MemoryWorkspaceStore,
  runId: string,
) {
  leftovers.push({ driver, store, runId });
  return WorkspaceSession.open({
    driver,
    store,
    runId,
    fixture: FILES,
    install: false,
  });
}

describe("opening a Code workspace on a sandbox as strict as Vercel's", () => {
  it("initialises the demo project although its folder does not exist yet", async () => {
    const { session, created } = await openDemo(
      new VercelLikeDriver(),
      new MemoryWorkspaceStore(),
      crypto.randomUUID(),
    );
    sessions.push(session);

    expect(created).toBe(true);
    expect(session.record.status).toBe("ready");
    expect(session.record.branch).toBe("main");
    expect(await session.workspace.handle.readFile("repo/src/index.js")).toBe(
      "export const one = 1;\n",
    );
    const log = await session.workspace.exec("git", ["log", "--oneline"]);
    expect(log.stdout).toContain("initial state");
  });

  it("stops with the step that failed instead of opening an empty workspace", async () => {
    await expect(
      openDemo(
        new VercelLikeDriver(failingInit),
        new MemoryWorkspaceStore(),
        crypto.randomUUID(),
      ),
    ).rejects.toThrow(/^init_failed:init:fatal: cannot mkdir repo/);
  });

  it("builds a failed workspace again instead of reattaching it as ready", async () => {
    let failing = true;
    const driver = new VercelLikeDriver((input) =>
      failing ? failingInit(input) : null,
    );
    const store = new MemoryWorkspaceStore();
    const runId = crypto.randomUUID();
    await expect(openDemo(driver, store, runId)).rejects.toThrow(/init_failed/);
    expect((await store.load(runId))?.status).toBe("failed");

    failing = false;
    const { session, created } = await openDemo(driver, store, runId);
    sessions.push(session);

    expect(created).toBe(true);
    expect(await session.workspace.handle.readFile("repo/src/index.js")).toBe(
      "export const one = 1;\n",
    );
  });
});

describe("the Code arm when the demo project's workspace will not open", () => {
  function stage(input: {
    driver: SandboxDriver;
    store: MemoryWorkspaceStore;
    runId: string;
    attemptNumber: number;
  }) {
    leftovers.push(input);
    return {
      identity: { userId: "u1", organizationId: "o1", workspaceId: "w1" },
      work: {
        runId: input.runId,
        attemptNumber: input.attemptNumber,
        objective: "Fix the failing test",
        stageInput: { stageKind: "open_workspace" },
      },
      runtime: {
        repository: {
          getRunInput: async () => ({
            surface: "coding",
            coding: { repository: DEMO_REPOSITORY, effort: "mittel" },
          }),
        },
        activity: async () => undefined,
        stores: { sandbox: () => input.driver, workspace: () => input.store },
      },
      signal: new AbortController().signal,
      state: {},
    } as unknown as ArmStageContext;
  }

  it("tries again shortly, then fails the run with the reason", async () => {
    const arm = new CodingArm();
    const base = {
      driver: new VercelLikeDriver(failingInit),
      store: new MemoryWorkspaceStore(),
      runId: crypto.randomUUID(),
    };

    expect(
      await arm.executeStage(stage({ ...base, attemptNumber: 1 })),
    ).toEqual({
      kind: "BLOCKED",
      reason: "workspace_unavailable",
      retryAfterSeconds: 20,
    });
    expect(
      await arm.executeStage(stage({ ...base, attemptNumber: 2 })),
    ).toMatchObject({ kind: "BLOCKED" });
    expect(
      await arm.executeStage(stage({ ...base, attemptNumber: 3 })),
    ).toMatchObject({
      kind: "FAILED",
      failureClass: "workspace_unavailable",
      retryable: false,
    });
  });

  it("opens the project on the next attempt once the sandbox works", async () => {
    let failing = true;
    const arm = new CodingArm();
    const base = {
      driver: new VercelLikeDriver((input) =>
        failing ? failingInit(input) : null,
      ),
      store: new MemoryWorkspaceStore(),
      runId: crypto.randomUUID(),
    };
    expect(
      await arm.executeStage(stage({ ...base, attemptNumber: 1 })),
    ).toMatchObject({ kind: "BLOCKED" });

    failing = false;
    const outcome = await arm.executeStage(
      stage({ ...base, attemptNumber: 2 }),
    );

    expect(outcome).toMatchObject({
      kind: "COMPLETE",
      output: { workspace: "ready" },
    });
    expect(
      (outcome as unknown as { output: { fileCount: number } }).output
        .fileCount,
    ).toBeGreaterThan(0);
  });
});
