import { describe, expect, it } from "vitest";
import { CodingArm } from "../src/lib/arms/coding";
import type { ArmStageContext } from "../src/lib/arms/types";
import type { DiscoveredCommand } from "../src/lib/coding/commands";

// Production 2026-12-07: an autonomous Code run fixed the demo project's
// bug, the repository's tests passed on the server, and the verdict was
// still "unverified" -- the build check was required for a project that
// has no build. The build is required where the repository declares one.

const command = (phase: DiscoveredCommand["phase"]): DiscoveredCommand => ({
  id: phase,
  phase,
  cmd: "npm",
  args: ["run", phase],
  source: `package.json#scripts.${phase}`,
  network: false,
});

const workspace = (phases: Array<DiscoveredCommand["phase"]>) => ({
  status: "stopped",
  driver: "vercel",
  handle: "osirus-ws-1",
  repository: null,
  branch: "main",
  commands: phases.map(command),
  languages: ["JavaScript"],
  frameworks: [],
});

const testRun = (exitCode: number) => ({
  command: "npm test",
  exitCode,
  stdout: exitCode === 0 ? "# pass 3\n# fail 0" : "# pass 2\n# fail 1",
  stderr: "",
  durationMs: 900,
});

function verify(state: Record<string, unknown>) {
  return new CodingArm().verify({
    identity: { userId: "u1", organizationId: "o1", workspaceId: "w1" },
    work: {
      runId: crypto.randomUUID(),
      stageId: crypto.randomUUID(),
      objective: "Die Tests schlagen fehl: finde den Fehler und behebe ihn",
      stageInput: { stageKind: "verify" },
    },
    runtime: {},
    signal: new AbortController().signal,
    state: {
      answer:
        "Die Steuer wird jetzt nach dem Rabatt berechnet. All tests pass.",
      workspaceDiff:
        "diff --git a/src/rechnung.js b/src/rechnung.js\n-  return netto * 1.19 - rabatt;\n+  return (netto - rabatt) * 1.19;\n",
      testResult: testRun(0),
      ...state,
    },
  } as unknown as ArmStageContext);
}

describe("the Code verdict", () => {
  it("verifies a fix whose tests pass in a repository that has no build", async () => {
    const verdict = await verify({ workspace: workspace(["install", "test"]) });

    expect(verdict.status).toBe("verified");
  });

  it("still requires the build a repository declares", async () => {
    const verdict = await verify({
      workspace: workspace(["install", "test", "build"]),
    });

    expect(verdict.status).toBe("unverified");
  });

  it("still requires a build when no workspace ran the repository's checks", async () => {
    const verdict = await verify({});

    expect(verdict.status).toBe("unverified");
  });

  it("rejects a fix whose tests fail, with or without a build", async () => {
    const failing = testRun(1);
    const verdict = await verify({
      workspace: workspace(["test"]),
      testResult: failing,
      buildResult: failing,
      answer: "Die Steuer wird jetzt nach dem Rabatt berechnet.",
    });

    expect(verdict.status).toBe("rejected");
  });
});
