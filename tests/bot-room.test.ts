import { describe, expect, it, vi } from "vitest";
import { LocalWorkspaceDriver } from "@/lib/sandbox/local";
import { runComputer } from "@/lib/agents/bot-computer";
import { computerHonesty } from "@/lib/agents/computer-honesty";
import {
  computerPlanMessages,
  computerWorthwhile,
} from "@/lib/agents/bot-computer-plan";

const visit = vi.hoisted(() =>
  vi.fn(async () => ({
    status: 200,
    title: "Dokumentation",
    visibleText: "Kapitel 1",
  })),
);
vi.mock("@/lib/computer/browser", () => ({
  SandboxBrowser: class {
    session = visit;
  },
}));

describe("bot room", () => {
  it("only reports files changed in the current turn, including edits of the same size", async () => {
    const driver = new LocalWorkspaceDriver();
    let archive: string | null = null;
    const saved = {
      load: async () => archive,
      save: async (data: string) => {
        archive = data;
        return true;
      },
    };
    const options = {
      workspaceId: "room",
      botId: "writer",
      driver,
      files: saved,
    };
    const seed = await runComputer({
      ...options,
      plan: async (steps) =>
        steps.length
          ? null
          : { command: "printf 1 > old.txt && printf 2 > new.txt", reason: "" },
    });
    await seed.release();
    const events: string[] = [];
    const edit = await runComputer({
      ...options,
      onCommand: (command: string) => events.push(command),
      onStep: (step) => events.push(step.output),
      plan: async (steps) =>
        steps.length
          ? null
          : { command: "printf 3 > new.txt && cat new.txt", reason: "" },
    });
    await edit.release();
    expect(edit.files).toEqual([{ path: "new.txt", size: 1 }]);
    expect(events).toEqual(["printf 3 > new.txt && cat new.txt", "3"]);
  });
  it("keeps binary downloads intact", async () => {
    const machine = await new LocalWorkspaceDriver().create({
      name: "room-bytes",
    });
    try {
      await machine.runCommand({
        cmd: "python3",
        args: ["-c", "open('image','wb').write(bytes([255,0,254]))"],
      });
      const data = await machine.readBytes?.("image");
      expect(Array.from(data ?? [])).toEqual([255, 0, 254]);
    } finally {
      await machine.stop();
    }
  });
  it("describes browser access according to the active plan", () => {
    expect(computerHonesty("internet").openInternet).toBe(true);
    expect(computerHonesty("registries").openInternet).toBe(false);
    expect(computerWorthwhile("Nutze den Browser")).toBe(true);
    const prompt = (network: "internet" | "registries") =>
      computerPlanMessages({
        botName: "Ada",
        message: "Nutze den Browser",
        network,
        steps: [],
      })[0]!.content;
    expect(prompt("internet")).toContain("browser https://");
    expect(prompt("registries")).not.toContain("browser https://");
  });
});
it("never opens a browser with a registries-only computer", async () => {
  const step = await runComputer({
    workspaceId: "room",
    botId: "no-network",
    driver: new LocalWorkspaceDriver(),
    network: "registries",
    plan: async () => ({ command: "browser https://example.org", reason: "" }),
  });
  expect(step.steps).toEqual([]);
  expect(step.error).toBe("computer_failed");
  await step.release();
});

it("returns visible text from the sandbox browser on a paid computer", async () => {
  const run = await runComputer({
    workspaceId: "room",
    botId: "web",
    driver: new LocalWorkspaceDriver(),
    network: "internet",
    plan: async (steps) =>
      steps.length ? null : { command: "browser https://1.1.1.1", reason: "" },
  });
  await run.release();
  expect(visit).toHaveBeenCalledWith({ url: "https://1.1.1.1/" });
  expect(run.steps[0]?.output).toBe("Dokumentation\nKapitel 1");
});
