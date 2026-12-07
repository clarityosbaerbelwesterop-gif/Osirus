import { z } from "zod";
import { describe, expect, it } from "vitest";
import type { AgentDecision } from "../src/lib/agent/decision";
import {
  callSignature,
  MAX_CALL_CUTS,
  runAgentLoop,
  type Decider,
  type LoopState,
} from "../src/lib/agent/loop";
import { ToolRegistry, type ToolContext } from "../src/lib/tools/registry";

// Live 2026-12-07: a slice ends at its deadline, sometimes while a tool call
// runs (a large repository's tests). The cut call was recorded as a failed
// attempt: the model was told the tool failed, the call counted against the
// tool budget, and the same command cut twice was refused for good
// ("already failed 2 times"). A cut call did not fail; it is now made again
// first thing in the next slice, without asking the model again.

const context: ToolContext = {
  runId: "11111111-1111-4111-8111-111111111111",
  stageId: "22222222-2222-4222-8222-222222222222",
  armId: "coding",
  organizationId: "33333333-3333-4333-8333-333333333333",
  workspaceId: "44444444-4444-4444-8444-444444444444",
};

/** A test run that outlasts the first `cutsBefore` slices it is started in. */
function tools(counter: { runs: number }, cutsBefore: number) {
  return new ToolRegistry({ approvalGate: async () => "approved" }).register({
    id: "workspace.run",
    title: "Run",
    summary: "Run the tests.",
    trust: "builtin",
    effect: "write",
    risk: "low",
    arms: ["coding"],
    inputSchema: z.object({ commandId: z.string() }),
    run: async (_input, ctx) => {
      counter.runs += 1;
      if (counter.runs > cutsBefore) return { exitCode: 0, stdout: "# pass 3" };
      // Runs until the slice ends, then reports what ended it.
      return await new Promise((_, reject) =>
        ctx.signal!.addEventListener("abort", () =>
          reject(ctx.signal!.reason as Error),
        ),
      );
    },
  });
}

function scripted(decisions: AgentDecision[]) {
  let index = 0;
  const calls = { count: 0 };
  const decide: Decider = async () => {
    calls.count += 1;
    const next = decisions[Math.min(index, decisions.length - 1)]!;
    index += 1;
    return next;
  };
  return { decide, calls };
}

const runTests: AgentDecision = {
  action: "USE_TOOL",
  summary: "Tests ausführen",
  toolId: "workspace.run",
  toolInput: { commandId: "test" },
};
const finish: AgentDecision = {
  action: "FINISH",
  summary: "Fertig",
  answer: "Alle Tests grün.",
};

/** One slice: its deadline passes after `ms`, or never. */
async function slice(input: {
  counter: { runs: number };
  cutsBefore: number;
  decide: Decider;
  resume?: LoopState;
  deadlineMs?: number;
}) {
  const controller = new AbortController();
  if (input.deadlineMs !== undefined)
    setTimeout(
      () => controller.abort(new Error("request_budget")),
      input.deadlineMs,
    );
  return runAgentLoop({
    objective: "Die Tests schlagen fehl",
    directives: [],
    context: [],
    tools: tools(input.counter, input.cutsBefore),
    toolContext: context,
    decide: input.decide,
    signal: controller.signal,
    ...(input.resume ? { resume: input.resume } : {}),
  });
}

describe("agent loop: a call cut by the end of a slice", () => {
  it("is made again first in the next slice, never counted as failed", async () => {
    // Arrange
    const counter = { runs: 0 };
    const { decide, calls } = scripted([runTests, finish]);

    // Act: two slices end during the test run, the third sees it through.
    const first = await slice({
      counter,
      cutsBefore: 2,
      decide,
      deadlineMs: 50,
    });
    const second = await slice({
      counter,
      cutsBefore: 2,
      decide,
      resume: first.state,
      deadlineMs: 50,
    });
    const third = await slice({
      counter,
      cutsBefore: 2,
      decide,
      resume: second.state,
    });

    // Assert
    expect([first.status, first.reason]).toEqual(["failed", "aborted"]);
    expect(first.state.pendingCall).toMatchObject({
      toolId: "workspace.run",
      cuts: 1,
    });
    // Not a failure: nothing recorded against the call, nothing told the
    // model it failed, nothing charged.
    const signature = callSignature("workspace.run", { commandId: "test" });
    expect(first.state.callLog?.[signature]).toBeUndefined();
    expect(first.state.toolCalls).toBe(0);
    expect(
      first.state.observations.some((note) => note.includes("failed")),
    ).toBe(false);
    expect(third.status).toBe("finished");
    expect(counter.runs).toBe(3);
    // The model chose the call once and finished once: the cut call was not
    // put back to it, and was never refused as a repeat.
    expect(calls.count).toBe(2);
    expect(third.state.toolCalls).toBe(1);
    expect(
      third.state.steps.some((step) => step.detail === "repeated_call"),
    ).toBe(false);
  });

  it("hands a call that never finishes within a slice back to the model", async () => {
    // Arrange
    const counter = { runs: 0 };
    const prompts: string[] = [];
    const { decide } = scripted([runTests, finish]);
    const watching: Decider = async (input) => {
      prompts.push(input.user);
      return decide(input);
    };

    // Act
    let state: LoopState | undefined;
    for (let cut = 0; cut <= MAX_CALL_CUTS; cut += 1) {
      const result = await slice({
        counter,
        cutsBefore: Number.POSITIVE_INFINITY,
        decide: watching,
        resume: state,
        deadlineMs: 20,
      });
      state = result.state;
    }
    const last = await slice({
      counter,
      cutsBefore: Number.POSITIVE_INFINITY,
      decide: watching,
      resume: state,
    });

    // Assert
    expect(counter.runs).toBe(MAX_CALL_CUTS + 1);
    expect(last.state.pendingCall).toBeUndefined();
    expect(prompts.at(-1)).toContain("call_outlasted_slices");
    expect(last.status).toBe("finished");
  });
});
