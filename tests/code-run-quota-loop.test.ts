import { describe, expect, it } from "vitest";
import {
  emptyState,
  MAX_REPLAN_STREAK,
  MAX_UNUSABLE_REPLIES,
  runAgentLoop,
  type Decider,
} from "../src/lib/agent/loop";
import { ToolRegistry, type ToolContext } from "../src/lib/tools/registry";

const context: ToolContext = {
  runId: "11111111-1111-4111-8111-111111111111",
  stageId: "22222222-2222-4222-8222-222222222222",
  armId: "coding",
  organizationId: "33333333-3333-4333-8333-333333333333",
  workspaceId: "44444444-4444-4444-8444-444444444444",
};

function registry() {
  return new ToolRegistry();
}

function scripted(
  decisions: Array<
    { action: "REPLAN" | "FINISH"; summary: string; answer?: string } | Error
  >,
) {
  const prompts: string[] = [];
  let index = 0;
  const decide: Decider = async () => {
    prompts.push("call");
    const next = decisions[Math.min(index, decisions.length - 1)];
    index += 1;
    if (next instanceof Error) throw next;
    return next;
  };
  return { decide, prompts };
}

const bounds = {
  maxSteps: 30,
  maxModelCalls: 30,
  maxConsecutiveFailures: 8,
  maxWallMs: 60_000,
};

describe("a useless model reply cannot keep spending the run", () => {
  it("stops after one retry and does not ask again", async () => {
    const { decide, prompts } = scripted([
      new Error("Structured model response did not contain JSON"),
    ]);
    const result = await runAgentLoop({
      objective: "Finde fünf Fehler. Ändere keinen Code.",
      directives: [],
      context: [],
      tools: registry(),
      toolContext: context,
      decide,
      bounds,
    });
    expect(result.reason).toBe("unusable_model_response");
    expect(result.status).toBe("exhausted");
    expect(prompts).toHaveLength(MAX_UNUSABLE_REPLIES);
    expect(result.state.unusableReplies).toBe(MAX_UNUSABLE_REPLIES);
    expect(result.state.steps.at(-1)?.summary).toMatch(/stoppt/);
  });

  it("keeps the failure count across a resume, so a yield cannot restart it", async () => {
    const { decide, prompts } = scripted([
      new Error("Structured model response did not contain JSON"),
      { action: "FINISH", summary: "Antwort", answer: "fertig" },
    ]);
    const result = await runAgentLoop({
      objective: "weiter",
      directives: [],
      context: [],
      tools: registry(),
      toolContext: context,
      decide,
      bounds,
      resume: {
        ...emptyState(),
        unusableReplies: MAX_UNUSABLE_REPLIES - 1,
      },
    });
    expect(result.reason).toBe("unusable_model_response");
    expect(prompts).toHaveLength(1);
    expect(result.state.answer).toBeUndefined();
  });

  it("stops a planner that only replans, before another planner call", async () => {
    const replans: string[] = [];
    const { decide, prompts } = scripted([
      { action: "REPLAN", summary: "Noch einmal planen" },
    ]);
    const result = await runAgentLoop({
      objective: "analysiere nur",
      directives: [],
      context: [],
      tools: registry(),
      toolContext: context,
      decide,
      bounds,
      hooks: {
        replan: async (reason) => {
          replans.push(reason);
          return { summary: "Plan bleibt" };
        },
      },
    });
    expect(result.reason).toBe("planner_loop");
    expect(prompts).toHaveLength(MAX_REPLAN_STREAK);
    expect(replans).toHaveLength(MAX_REPLAN_STREAK - 1);
  });
});
