import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AgentDecision } from "../src/lib/agent/decision";
import type { LoopState } from "../src/lib/agent/loop";
import { MemoryPlanRevisionStore } from "../src/lib/agent/plan";
import type { Toolbox } from "../src/lib/agent/toolbox";
import type { ArmRuntime, ArmStageContext } from "../src/lib/arms/types";
import { MemoryWorkspaceStore } from "../src/lib/coding/store";
import type { RunAllowance } from "../src/lib/runtime/dispatch";
import { MemoryMissionStore } from "../src/lib/runtime/missions";
import { pendingBudgetOf } from "../src/lib/runtime/settlement";
import { ToolRegistry } from "../src/lib/tools/registry";

// How a long piece of Code work ends. Until December 2026 every task got 28
// tool calls whatever its effort, a last answer cut off by the end of its
// slice failed the whole run, and a model that never answered within a slice
// was asked again for as long as the slices lasted.
//
// The real coding arm and agent loop; the model and the clock are scripted.

vi.mock("../src/lib/db/client", () => ({
  queryAs: async () => [],
  querySystem: async () => [],
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));

const { CodingArm } = await import("../src/lib/arms/coding");

class Arm extends CodingArm {
  work(context: ArmStageContext, toolbox: Toolbox) {
    return this.loopAnswer(context, toolbox);
  }
}

const MINUTE = 60_000;
/** What a request or a tick leaves a slice: four minutes. */
const SLICE_MS = 4 * MINUTE;

let clock = 0;
beforeEach(() => {
  clock = Date.parse("2026-12-22T08:00:00Z");
  vi.spyOn(Date, "now").mockImplementation(() => clock);
});
afterEach(() => {
  vi.restoreAllMocks();
});

type Call = { system: string; user: string; signal?: AbortSignal };

/** A run whose work is driven slice by slice, its state kept in between. */
function codeRun(input: {
  model: (call: Call, index: number) => Promise<AgentDecision>;
  plain?: (call: Call) => Promise<string>;
  budget?: Partial<RunAllowance>;
  /** Minutes of working time the run has from now on. */
  workMinutes?: number;
}) {
  const calls: Call[] = [];
  const reads: string[] = [];
  const messages: string[] = [];
  const state: Record<string, unknown> = {};
  const workUntil =
    input.workMinutes === undefined
      ? undefined
      : clock + input.workMinutes * MINUTE;
  // What the settlement of each slice charges to the run (dispatch.ts).
  const used = {
    modelCalls: input.budget?.usedModelCalls ?? 0,
    toolCalls: input.budget?.usedToolCalls ?? 0,
  };
  let end = new AbortController();
  const call = (message: {
    messages: Array<{ role: string; content: string }>;
    signal?: AbortSignal;
  }): Call => ({
    system: message.messages[0]!.content,
    user: message.messages[1]!.content,
    signal: message.signal,
  });
  const runtime = {
    provider: {
      modelId: () => "test/model",
      structured: async (
        request: Parameters<typeof call>[0] & {
          validate: (raw: unknown) => unknown;
        },
      ) => {
        calls.push(call(request));
        const decision = await input.model(calls.at(-1)!, calls.length);
        return { value: request.validate(decision), usage: {} };
      },
      complete: async (request: Parameters<typeof call>[0]) => {
        calls.push(call(request));
        if (!input.plain) throw new Error("no plain answer expected");
        return { text: await input.plain(calls.at(-1)!), usage: {} };
      },
    },
    repository: {
      createModelCall: async () => randomUUID(),
      finishModelCall: async () => undefined,
      createMessage: async (message: { content: string }) => {
        messages.push(message.content);
        return randomUUID();
      },
      getSessionMessages: async () => [],
      userNotes: async () => [],
      approvalStatus: async () => null,
    },
    memory: {},
    skills: {},
    activity: async () => ({ id: randomUUID() }),
    emitDelta: async () => undefined,
    stores: {
      workspace: () => new MemoryWorkspaceStore(),
      plans: () => new MemoryPlanRevisionStore(),
      missions: () => new MemoryMissionStore(),
    },
  } as unknown as ArmRuntime;
  const registry = new ToolRegistry().register({
    id: "workspace.read",
    title: "Read",
    summary: "Read a file.",
    trust: "builtin",
    effect: "read",
    risk: "low",
    arms: ["coding"],
    inputSchema: z.object({ path: z.string() }),
    run: async ({ path }) => {
      reads.push(path);
      return { path, content: `content of ${path}` };
    },
  });
  const toolbox: Toolbox = {
    registry,
    evidence: [],
    record: () => undefined,
    sandboxStatus: "ready",
    performance: [],
    dispose: async () => undefined,
  };
  return {
    calls,
    reads,
    messages,
    state,
    loop: () => state.loopState as LoopState | undefined,
    /** Ends the slice as its deadline does. */
    endSlice: () => end.abort(new Error("background_budget")),
    slice: async (leftMs = SLICE_MS) => {
      end = new AbortController();
      delete state.pendingBudget;
      const outcome = await new Arm().work(
        {
          identity: {
            userId: "user-1",
            organizationId: "org-1",
            workspaceId: "ws-1",
          },
          work: {
            runId: "run-1",
            stageId: "stage-1",
            sessionId: "session-1",
            workspaceId: "ws-1",
            objective: "Baue den Import um",
            capability: "coding",
            attemptNumber: 1,
            stageInput: { armId: "coding", stageKind: "answer" },
            budget: {
              maxModelCalls: null,
              maxToolCalls: null,
              maxWallClockMs: null,
              usedWallClockMs: 0,
              ...input.budget,
              usedModelCalls: used.modelCalls,
              usedToolCalls: used.toolCalls,
            },
          } as unknown as ArmStageContext["work"],
          runtime,
          state,
          signal: end.signal,
          deadlineAt: clock + leftMs,
          workUntil,
        },
        toolbox,
      );
      const charge = pendingBudgetOf(state);
      used.modelCalls += charge.modelCalls;
      used.toolCalls += charge.toolCalls;
      return outcome;
    },
  };
}

const read = (index: number): AgentDecision => ({
  action: "USE_TOOL",
  summary: `Datei ${index} lesen`,
  toolId: "workspace.read",
  toolInput: { path: `src/${index}.ts` },
});
const answer = (text: string): AgentDecision => ({
  action: "RESPOND",
  summary: "Antwort",
  answer: text,
});
/** The last call of a loop at its limit asks for the answer only. */
const closes = (call: Call) => call.system.includes("RESPOND now");

/** A call that is still running when the slice ends. */
const cutOff = (run: () => { endSlice: () => void }, lastsMs: number) => {
  clock += lastsMs;
  run().endSlice();
  return Promise.reject(new Error("This operation was aborted"));
};

describe("how far the work in the repository may go", () => {
  it("is what the run's effort gives it, not 28 tool calls for every task", async () => {
    // Arrange: a run on "ultra", and a model that always finds more to read.
    const run = codeRun({
      model: async (call, index) =>
        closes(call) ? answer("Stand der Arbeit") : read(index),
      budget: { maxModelCalls: 500, maxToolCalls: 1200 },
    });

    // Act
    const outcome = await run.slice();

    // Assert
    expect(outcome.kind).toBe("COMPLETE");
    expect(run.reads.length).toBeGreaterThan(400);
    expect(run.calls.length).toBeLessThan(500);
    expect(run.messages).toEqual(["Stand der Arbeit"]);
  });

  it("leaves the calls the rest of the run needs", async () => {
    // Arrange: 60 of 80 calls are spent before the work starts.
    const run = codeRun({
      model: async (call, index) =>
        closes(call) ? answer("Stand der Arbeit") : read(index),
      budget: { maxModelCalls: 80, usedModelCalls: 60 },
    });

    // Act
    const outcome = await run.slice();

    // Assert: twelve calls of work and one for the answer, seven left.
    expect(outcome.kind).toBe("COMPLETE");
    expect(run.calls).toHaveLength(13);
    expect(run.state.pendingBudget).toMatchObject({ modelCalls: 13 });
  });
});

describe("when the run's working time ends", () => {
  it("closes with an answer in the same slice instead of handing back", async () => {
    // Arrange: two minutes left, and every call takes half a minute.
    const run = codeRun({
      workMinutes: 2,
      model: async (call, index) => {
        clock += 30_000;
        return closes(call) ? answer("Fertig bis auf die Tests") : read(index);
      },
    });

    // Act
    const outcome = await run.slice();

    // Assert: the closing call knows why it closes and what was done.
    expect(outcome.kind).toBe("COMPLETE");
    expect(run.reads).toHaveLength(4);
    const last = run.calls.at(-1)!;
    expect(last.system).toContain("The working time of this run is over.");
    expect(last.user).toContain("4. USE_TOOL workspace.read -> ok");
    expect(run.messages).toEqual(["Fertig bis auf die Tests"]);
  });

  it("asks a later slice for nothing but the answer", async () => {
    // Arrange: the slice before handed back shortly before the end.
    const run = codeRun({
      workMinutes: 5,
      model: async (call, index) => {
        clock += 50_000;
        return closes(call) ? answer("Stand der Arbeit") : read(index);
      },
    });
    expect((await run.slice()).kind).toBe("PROGRESS");
    const before = run.calls.length;
    clock += 10 * MINUTE;

    // Act
    const outcome = await run.slice();

    // Assert
    expect(outcome.kind).toBe("COMPLETE");
    expect(run.calls.slice(before).map(closes)).toEqual([true]);
  });
});

describe("the closing answer", () => {
  it("is asked for again in the next slice when the end of the slice cut it off", async () => {
    // Arrange: the first closing call outlasts its slice.
    let closing = 0;
    const run = codeRun({
      budget: { maxModelCalls: 80, usedModelCalls: 68 },
      model: async (call, index) => {
        if (!closes(call)) return read(index);
        closing += 1;
        return closing === 1
          ? cutOff(() => run, 3 * MINUTE)
          : answer("Stand der Arbeit");
      },
    });

    // Act
    const first = await run.slice();
    const kept = run.loop()?.steps.length;
    const charged = run.state.pendingBudget;
    const second = await run.slice();

    // Assert: nothing is done twice, and the call that was cut is not paid.
    expect(first.kind).toBe("PROGRESS");
    expect(kept).toBe(4);
    expect(charged).toMatchObject({ modelCalls: 4, toolCalls: 4 });
    expect(second.kind).toBe("COMPLETE");
    expect(run.reads).toHaveLength(4);
    expect(run.messages).toEqual(["Stand der Arbeit"]);
  });

  it("waits out a provider that is busy, and keeps the work", async () => {
    // Arrange
    let closing = 0;
    const run = codeRun({
      budget: { maxModelCalls: 80, usedModelCalls: 68 },
      model: async (call, index) => {
        if (!closes(call)) return read(index);
        closing += 1;
        if (closing > 1) return answer("Stand der Arbeit");
        throw Object.assign(new Error("busy"), {
          name: "ProviderError",
          code: "rate_limited",
          retryAfterMs: 90_000,
        });
      },
    });

    // Act
    const first = await run.slice();
    const second = await run.slice();

    // Assert
    expect(first).toEqual({
      kind: "BLOCKED",
      reason: "provider_rate_limited",
      retryAfterSeconds: 90,
    });
    expect(second.kind).toBe("COMPLETE");
    expect(run.reads).toHaveLength(4);
  });

  it("is taken as plain text from a model that keeps to no format", async () => {
    // Arrange
    const run = codeRun({
      budget: { maxModelCalls: 80, usedModelCalls: 68 },
      model: async (call, index) => {
        if (closes(call)) throw new Error("no JSON in the reply");
        return read(index);
      },
      plain: async () => "Der Import ist umgebaut, die Tests fehlen.",
    });

    // Act
    const outcome = await run.slice();

    // Assert: both calls count.
    expect(outcome.kind).toBe("COMPLETE");
    expect(run.messages).toEqual([
      "Der Import ist umgebaut, die Tests fehlen.",
    ]);
    expect(run.state.pendingBudget).toMatchObject({ modelCalls: 6 });
  });
});

describe("a model that does not answer within a slice", () => {
  it("ends the run after four such slices and says so", async () => {
    // Arrange
    const run = codeRun({ model: () => cutOff(() => run, 3.9 * MINUTE) });

    // Act
    const kinds: string[] = [];
    for (let index = 0; index < 3; index += 1)
      kinds.push((await run.slice()).kind);
    const last = await run.slice();

    // Assert
    expect(kinds).toEqual(["PROGRESS", "PROGRESS", "PROGRESS"]);
    expect(last).toMatchObject({
      kind: "FAILED",
      failureClass: "model_too_slow",
      retryable: false,
    });
  });

  it("starts counting again once a step is done", async () => {
    // Arrange: three slices without a step, one with, three without.
    const slow = [1, 2, 3, 5, 6, 7];
    let slice = 0;
    const run = codeRun({
      model: async (_call, index) =>
        slow.includes(slice) || run.reads.length > 0
          ? cutOff(() => run, 3.9 * MINUTE)
          : read(index),
    });

    // Act
    const kinds: string[] = [];
    for (slice = 1; slice <= 7; slice += 1)
      kinds.push((await run.slice()).kind);

    // Assert
    expect(run.reads).toHaveLength(1);
    expect(kinds).toEqual(Array(7).fill("PROGRESS"));
  });

  it("does not hold a slice against the model that had no time for it", async () => {
    // Arrange: every slice starts with one minute left.
    const run = codeRun({ model: () => cutOff(() => run, MINUTE) });

    // Act
    const kinds: string[] = [];
    for (let index = 0; index < 6; index += 1)
      kinds.push((await run.slice(MINUTE)).kind);

    // Assert
    expect(kinds).toEqual(Array(6).fill("PROGRESS"));
  });
});
