import { spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { CodingArm } from "../src/lib/arms/coding";
import type { ArmStageContext } from "../src/lib/arms/types";
import { WorkspaceSession } from "../src/lib/coding/session";
import { MemoryWorkspaceStore } from "../src/lib/coding/store";
import { workspaceTools } from "../src/lib/coding/tools";
import type { SandboxHandle } from "../src/lib/sandbox/driver";
import { LocalWorkspaceDriver } from "../src/lib/sandbox/local";
import type { ToolContext } from "../src/lib/tools/registry";
import { bothWays } from "./helpers/workbench";

// Live 2026-12-07: a slice ends at 240 s and the platform ends the function
// at 300 s, while a large repository's tests and build run longer. A command
// cut at the slice's end was recorded as a failure (the local driver even
// reported "exit code null" as a result), the next slice started it from
// scratch, and the checks stage started over from its first phase every
// slice -- it could never finish. Commands now run as jobs in the workspace:
// cut, they keep running, and the next slice takes their result.
//
// Real processes in a temporary directory. The local driver keeps no
// process between calls, so the test gives it the one thing Vercel Sandbox
// has and it lacks: starting a process in the background.

const FIXTURE = [
  {
    path: "package.json",
    content: JSON.stringify(
      {
        name: "jobs",
        private: true,
        type: "module",
        scripts: { test: "node slow-test.js", build: "node build.js" },
      },
      null,
      2,
    ),
  },
  {
    // Slower than the first slice below, and it says each time it starts.
    path: "slow-test.js",
    content: [
      'import { appendFileSync } from "node:fs";',
      'appendFileSync("runs.log", "test\\n");',
      'setTimeout(() => console.log("# pass 1"), 2500);',
      "",
    ].join("\n"),
  },
  {
    path: "build.js",
    content: [
      'import { appendFileSync } from "node:fs";',
      'appendFileSync("runs.log", "build\\n");',
      "",
    ].join("\n"),
  },
];

const sessions: WorkspaceSession[] = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.destroy();
});

async function open() {
  const { session } = await WorkspaceSession.open({
    driver: new LocalWorkspaceDriver(),
    store: new MemoryWorkspaceStore(),
    runId: crypto.randomUUID(),
    fixture: FIXTURE,
    install: false,
  });
  sessions.push(session);
  // What Vercel Sandbox does with detached: true.
  const handle = session.workspace.handle as SandboxHandle & {
    resolveInside(path: string): Promise<string>;
  };
  handle.startBackground = async ({ cmd, args, cwd }) => {
    const dir = await handle.resolveInside(cwd ?? ".");
    spawn(cmd, args ?? [], {
      cwd: dir,
      detached: true,
      stdio: "ignore",
      env: {
        PATH: process.env.PATH ?? "",
        HOME: dir,
        LANG: "C.UTF-8",
        NODE_ENV: "development",
      } as NodeJS.ProcessEnv,
    }).unref();
  };
  return session;
}

/** A signal that ends like a slice: its deadline passes mid-command. */
function sliceEndingAfter(ms: number) {
  const controller = new AbortController();
  setTimeout(() => controller.abort(new Error("request_budget")), ms);
  return controller.signal;
}

const context: ToolContext = {
  runId: "r",
  stageId: "stage-1",
  armId: "coding",
  organizationId: "o",
  workspaceId: "w",
};

bothWays(() => {
  describe("long commands across slices", () => {
    it("keeps a cut command running and hands its result to the same call in the next slice", async () => {
      // Arrange
      const session = await open();
      const run = workspaceTools(
        async () => session.workspace,
        () => session.commands,
      ).find((tool) => tool.id === "workspace.run")!;

      // Act
      const firstSlice = run.run(
        { commandId: "test" },
        { ...context, worldVersion: 3, signal: sliceEndingAfter(600) },
      );
      await expect(firstSlice).rejects.toThrow("request_budget");
      const nextSlice = (await run.run(
        { commandId: "test" },
        { ...context, worldVersion: 3 },
      )) as { exitCode: number | null; stdout: string };

      // Assert
      expect(nextSlice.exitCode).toBe(0);
      expect(nextSlice.stdout).toContain("# pass 1");
      // Started once: the next slice took the running job's result.
      expect(await session.workspace.read("runs.log")).toBe("test\n");
    }, 30_000);

    it("runs the command again once the work changed", async () => {
      // Arrange
      const session = await open();
      const run = workspaceTools(
        async () => session.workspace,
        () => session.commands,
      ).find((tool) => tool.id === "workspace.run")!;
      await run.run({ commandId: "test" }, { ...context, worldVersion: 3 });

      // Act: the agent edited something in between.
      await run.run({ commandId: "test" }, { ...context, worldVersion: 4 });

      // Assert
      expect(await session.workspace.read("runs.log")).toBe("test\ntest\n");
    }, 30_000);

    it("continues the checks where the last slice left them", async () => {
      // Arrange
      const session = await open();

      // Act
      await expect(
        session.runChecks(sliceEndingAfter(600), "checks:stage-7"),
      ).rejects.toThrow("request_budget");
      const runs = await session.runChecks(undefined, "checks:stage-7");

      // Assert
      expect(runs.map((check) => [check.phase, check.exitCode])).toEqual([
        ["test", 0],
        ["build", 0],
      ]);
      expect(await session.workspace.read("runs.log")).toBe("test\nbuild\n");
    }, 30_000);

    it("hands the checks stage back at a slice deadline instead of failing it", async () => {
      // Arrange
      const session = await open();
      class Arm extends CodingArm {
        protected override async reopen() {
          return session;
        }
      }
      const stage = (signal?: AbortSignal) =>
        (
          new Arm() as unknown as {
            runChecksStage(context: ArmStageContext): Promise<{ kind: string }>;
          }
        ).runChecksStage({
          identity: { userId: "u", organizationId: "o", workspaceId: "w" },
          work: {
            runId: "r",
            stageId: "stage-9",
            objective: "Behebe den Fehler",
            stageInput: { stageKind: "checks" },
          },
          runtime: { activity: async () => undefined },
          signal: signal ?? new AbortController().signal,
          state: {},
        } as unknown as ArmStageContext);

      // Act
      const cut = await stage(sliceEndingAfter(600));
      const next = await stage();

      // Assert: no attempt spent, and the next slice finished the checks.
      expect(cut.kind).toBe("PROGRESS");
      expect(next.kind).not.toBe("PROGRESS");
      expect(await session.workspace.read("runs.log")).toBe("test\nbuild\n");
    }, 30_000);
  });
});
