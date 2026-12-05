import { describe, expect, it } from "vitest";
import {
  COMPUTER_REPEAT_LIMIT,
  repeatsItself,
  runComputer,
} from "../src/lib/agents/bot-computer";
import { LocalWorkspaceDriver } from "../src/lib/sandbox/local";

// Harness guards on the bot's computer: a planner stuck on one command
// ends the run, and keys a command prints never reach the model or screen.

describe("bot computer harness guards", () => {
  it("stops when the planner asks for the same command a third time", async () => {
    expect(COMPUTER_REPEAT_LIMIT).toBe(2);
    const driver = new LocalWorkspaceDriver();
    let asked = 0;
    const run = await runComputer({
      driver,
      workspaceId: "w",
      botId: "stuck",
      plan: async () => {
        asked += 1;
        return { command: "echo again", reason: "" };
      },
    });
    expect(run.steps.map((step) => step.output)).toEqual(["again", "again"]);
    expect(asked).toBe(3);
    await run.release();
  });

  it("counts a changed command as progress", () => {
    const step = (command: string) => ({
      command,
      reason: "",
      exitCode: 0,
      output: "",
      durationMs: 1,
    });
    expect(repeatsItself([step("a"), step("a")], " a ")).toBe(true);
    expect(repeatsItself([step("a"), step("b")], "a")).toBe(false);
    expect(repeatsItself([step("a")], "a")).toBe(false);
  });

  it("removes a key a command printed before anyone sees the output", async () => {
    const driver = new LocalWorkspaceDriver();
    const fake = `nvapi-${"x".repeat(30)}`;
    const run = await runComputer({
      driver,
      workspaceId: "w",
      botId: "leaky",
      plan: async (steps) =>
        steps.length ? null : { command: `echo KEY=${fake}`, reason: "" },
    });
    expect(run.steps[0]?.output).not.toContain(fake);
    expect(run.steps[0]?.output).toContain("[REDACTED]");
    await run.release();
  });
});
