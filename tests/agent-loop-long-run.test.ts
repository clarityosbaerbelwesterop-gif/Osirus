import { z } from "zod";
import { describe, expect, it } from "vitest";
import type { AgentDecision } from "../src/lib/agent/decision";
import {
  runAgentLoop,
  stepHistory,
  type AgentStep,
  type LoopInput,
  type LoopState,
} from "../src/lib/agent/loop";
import { ToolRegistry, type ToolContext } from "../src/lib/tools/registry";

// A loop that works for hours makes hundreds of steps. What its model reads
// again with every call, and what every slice saves, must not grow with them.

const context: ToolContext = {
  runId: "11111111-1111-4111-8111-111111111111",
  stageId: "22222222-2222-4222-8222-222222222222",
  armId: "coding",
  organizationId: "33333333-3333-4333-8333-333333333333",
  workspaceId: "44444444-4444-4444-8444-444444444444",
};

/** Reads the file asked for; the text it holds is `size` characters long. */
function files(size = 20) {
  const reads: string[] = [];
  const tools = new ToolRegistry().register({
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
      return { content: `<${path}>${"x".repeat(size)}` };
    },
  });
  return { tools, reads };
}

const read = (path: string): AgentDecision => ({
  action: "USE_TOOL",
  summary: `${path} lesen`,
  toolId: "workspace.read",
  toolInput: { path },
});
const finish: AgentDecision = {
  action: "FINISH",
  summary: "Fertig",
  answer: "Alles gelesen.",
};

/** Runs the loop through these decisions and returns every prompt it made. */
async function play(
  decisions: AgentDecision[],
  tools: ToolRegistry,
  extra: Partial<LoopInput> = {},
) {
  const prompts: string[] = [];
  const result = await runAgentLoop({
    objective: "Lies das Repository",
    directives: [],
    context: [],
    tools,
    toolContext: context,
    bounds: { maxSteps: 200, maxToolCalls: 200, maxModelCalls: 200 },
    decide: async ({ user }) => {
      prompts.push(user);
      return decisions[prompts.length - 1]!;
    },
    ...extra,
  });
  return { prompts, result };
}

/** Which of the read files a prompt still shows the content of. */
const shown = (prompt: string) =>
  [...prompt.matchAll(/<(f\d+)>/g)].map((match) => match[1]);

const names = (count: number) =>
  Array.from({ length: count }, (_, index) => `f${index}`);

describe("what a long loop reads again with every call", () => {
  it("is its newest six results unless the task asks for more", async () => {
    const { tools } = files();

    const { prompts } = await play([...names(10).map(read), finish], tools);

    expect(shown(prompts.at(-1)!)).toEqual([
      "f4",
      "f5",
      "f6",
      "f7",
      "f8",
      "f9",
    ]);
    expect(prompts.at(-1)).toContain("4 earlier observation(s) omitted");
  });

  it("is more of them while they are small, up to the window's count", async () => {
    const { tools } = files();
    const observationWindow = { maxCount: 8, maxChars: 30_000 };

    const { prompts } = await play([...names(10).map(read), finish], tools, {
      observationWindow,
    });

    expect(shown(prompts.at(-1)!)).toEqual(names(10).slice(2));
    expect(prompts.at(-1)).toContain("2 earlier observation(s) omitted");
  });

  it("stays at six when they are large, however wide the window", async () => {
    const { tools } = files(5_000);
    const observationWindow = { maxCount: 24, maxChars: 20_000 };

    const { prompts } = await play([...names(10).map(read), finish], tools, {
      observationWindow,
    });

    expect(shown(prompts.at(-1)!)).toHaveLength(6);
  });
});

describe("what a long loop saves with every slice", () => {
  it("keeps its newest results only, and still counts the others", async () => {
    // Arrange
    const { tools } = files();

    // Act
    const { prompts, result } = await play(
      [...names(60).map(read), finish],
      tools,
    );

    // Assert: 60 results, the newest 24 kept, six of them shown.
    expect(result.state.observations.length).toBeLessThanOrEqual(25);
    expect(result.state.observations.at(-1)).toContain("<f59>");
    expect(
      result.state.observations.length +
        (result.state.omittedObservations ?? 0),
    ).toBe(60);
    expect(prompts.at(-1)).toContain("54 earlier observation(s) omitted");
    expect(result.state.steps).toHaveLength(61);
  });

  it("goes on from a state saved before results were left out", async () => {
    // Arrange: a run started by the version before this one.
    const { tools } = files();
    const old = await play(names(9).map(read), tools, {
      bounds: { maxSteps: 9, maxToolCalls: 200, maxModelCalls: 200 },
    });
    const saved = structuredClone(old.result.state) as LoopState;
    delete saved.omittedObservations;
    for (const call of Object.values(saved.callLog ?? {}))
      delete call.observation;

    // Act
    const { prompts, result } = await play([read("f9"), finish], tools, {
      resume: saved,
    });

    // Assert
    expect(result.status).toBe("finished");
    expect(shown(prompts.at(-1)!)).toEqual(names(10).slice(4));
  });
});

describe("reading the same file again", () => {
  it("is refused while its content is still in the prompt", async () => {
    const { tools, reads } = files();

    const { prompts } = await play(
      [read("f0"), read("f0"), read("f0"), read("f0"), finish],
      tools,
    );

    expect(reads).toEqual(["f0", "f0", "f0"]);
    expect(prompts.at(-1)).toContain("already ran 3 times");
  });

  it("works once its content has left the prompt", async () => {
    const { tools, reads } = files();
    const others = names(8).slice(1).map(read);

    const { prompts } = await play(
      [read("f0"), read("f0"), read("f0"), ...others, read("f0"), finish],
      tools,
    );

    expect(reads.filter((path) => path === "f0")).toHaveLength(4);
    expect(shown(prompts.at(-1)!)).toContain("f0");
  });
});

describe("the steps as the model reads them", () => {
  const step = (
    index: number,
    toolId = "workspace.read",
    outcome: AgentStep["outcome"] = "ok",
  ) =>
    ({
      index,
      action: "USE_TOOL",
      toolId,
      outcome,
      summary: `Schritt ${index + 1}`,
      evidenceRefs: [],
      latencyMs: 1,
    }) as unknown as AgentStep;
  const effectOf = (toolId: string) =>
    toolId === "workspace.read" ? "read" : "workspace";
  const steps = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      index === 3
        ? step(index, "workspace.write")
        : index === 5
          ? step(index, "workspace.run", "error")
          : step(index),
    );

  it("are listed line by line while they are few", () => {
    const text = stepHistory(steps(79), effectOf);

    expect(text.split("\n")).toHaveLength(79);
    expect(text).toContain("1. USE_TOOL workspace.read -> ok: Schritt 1");
  });

  it("become counts and changes once they are old", () => {
    const lines = stepHistory(steps(100), effectOf).split("\n");

    expect(lines.slice(0, 4)).toEqual([
      "Steps 1 to 40 in short: 38x workspace.read, 1x workspace.write, 1x workspace.run (1 failed).",
      "Changes and commands among them:",
      "4. workspace.write: Schritt 4",
      "41. USE_TOOL workspace.read -> ok: Schritt 41",
    ]);
    expect(lines).toHaveLength(63);
  });

  it("only ever grow at the end in between, so a prompt cache keeps fitting", () => {
    const texts = Array.from({ length: 40 }, (_, extra) =>
      stepHistory(steps(80 + extra), effectOf),
    );

    for (let index = 1; index < texts.length; index += 1)
      expect(texts[index]!.startsWith(texts[index - 1]!)).toBe(true);
  });

  it("stay a bounded text in a run of a thousand steps", () => {
    const text = stepHistory(steps(1_000), effectOf);

    expect(text.split("\n").length).toBeLessThan(85);
  });
});

describe("the working time a loop has left", () => {
  const NOW = Date.parse("2026-12-22T08:00:00Z");
  const told = async (minutesLeft: number | undefined) => {
    const { prompts } = await play([finish], files().tools, {
      now: () => NOW,
      workUntil:
        minutesLeft === undefined ? undefined : NOW + minutesLeft * 60_000,
    });
    return prompts[0]!;
  };

  it("is no topic while there is plenty, or when it has no end", async () => {
    expect(await told(45)).not.toContain("Working time left");
    expect(await told(undefined)).not.toContain("Working time left");
  });

  it("is named in the last half hour, without rushing the work", async () => {
    const prompt = await told(20);

    expect(prompt).toContain("Working time left: about 20 minute(s).");
    expect(prompt).not.toContain("Start nothing new");
  });

  it("asks for the end of the work in the last ten minutes", async () => {
    expect(await told(8)).toContain(
      "Working time left: about 8 minute(s). Start nothing new",
    );
  });
});
