import { describe, expect, it, vi } from "vitest";
import {
  COMPUTER_COMMAND_SECONDS,
  COMPUTER_MAX_STEPS,
  computerFallback,
  computerMaterial,
  computerName,
  computerPlanMessages,
  computerWorthwhile,
  parseComputerStep,
  publicArtifact,
  publicStep,
  stepCommand,
} from "../src/lib/agents/bot-computer-plan";
import {
  runComputer,
  restoreFolder,
  saveFolder,
  openComputer,
  type ComputerPlanner,
} from "../src/lib/agents/bot-computer";
import {
  UnconfiguredSandbox,
  type SandboxDriver,
} from "../src/lib/sandbox/driver";
import { LocalWorkspaceDriver } from "../src/lib/sandbox/local";

// Every bot's own cloud computer (Grok's code runner / Open Terminal):
// files, shell, packages and processes on a persistent machine per bot.

function scripted(commands: string[]): ComputerPlanner {
  const queue = [...commands];
  return async () => {
    const command = queue.shift();
    return command ? { command, reason: "Test" } : null;
  };
}

describe("when a bot uses its computer", () => {
  it("considers it for computing, files and code, not for chat", () => {
    for (const message of [
      "Rechne 17 hoch 23 aus",
      "Erstelle eine CSV-Datei mit den Monaten",
      "Run this python script and tell me the result",
      "Installiere numpy und berechne den Median von 3, 9, 4",
      "Was liegt in deinem Ordner?",
      "Konvertiere dieses JSON in YAML",
    ])
      expect(computerWorthwhile(message), message).toBe(true);
    for (const message of [
      "Hallo!",
      "Danke dir!",
      "In einem Satz: Was ist Photosynthese?",
      "Wie viele Tage hat ein Schaltjahr? Nur die Zahl.",
      "Schreib mir ein kurzes Gedicht über den Herbst.",
    ])
      expect(computerWorthwhile(message), message).toBe(false);
  });

  it("names one machine per bot and workspace, stable and anonymous", () => {
    const name = computerName("ws-1", "bot-1");
    expect(name).toMatch(/^osirus-pc-[0-9a-f]{24}$/);
    expect(computerName("ws-1", "bot-1")).toBe(name);
    expect(computerName("ws-1", "bot-2")).not.toBe(name);
    expect(computerName("ws-2", "bot-1")).not.toBe(name);
  });

  it("reads the planner's next command, and nothing else", () => {
    expect(
      parseComputerStep(
        'Sure: {"command": "python3 -c \\"print(1)\\"", "reason": "Rechnet"}',
      ),
    ).toEqual({ command: 'python3 -c "print(1)"', reason: "Rechnet" });
    expect(
      parseComputerStep('{"command": null, "reason": "fertig"}'),
    ).toBeNull();
    expect(parseComputerStep('{"command": "   "}')).toBeNull();
    expect(parseComputerStep("no json")).toBeNull();
    expect(parseComputerStep(`{"command": "${"x".repeat(9000)}"}`)).toBeNull();
  });

  it("hands the answering model the real output and nothing invented", () => {
    const material = computerMaterial({
      steps: [
        {
          command: "echo 42",
          reason: "",
          exitCode: 0,
          output: "42",
          durationMs: 5,
        },
      ],
    });
    expect(material).toContain("$ echo 42");
    expect(material).toContain("[exit 0]");
    expect(material).toMatch(/never invent results/);
    expect(computerMaterial({ steps: [] })).toBe("");
    const long = publicStep({
      command: "yes",
      reason: "",
      exitCode: 0,
      output: "y\n".repeat(5000),
      durationMs: 1,
    });
    expect(long.output.length).toBeLessThan(2_100);
  });

  it("hands a produced file to the browser, path and size only", () => {
    expect(publicArtifact({ path: "report.md", size: 128 })).toEqual({
      path: "report.md",
      size: 128,
    });
    expect(publicArtifact({ path: "a/b.csv", size: null })).toEqual({
      path: "a/b.csv",
      size: null,
    });
    const long = publicArtifact({ path: "x".repeat(900), size: 1 });
    expect(long.path.length).toBeLessThanOrEqual(400);
  });

  it("tells the answering model which files were built, so it names them", () => {
    const material = computerMaterial({
      steps: [
        {
          command: "echo hi > report.md",
          reason: "",
          exitCode: 0,
          output: "",
          durationMs: 1,
        },
      ],
      files: [{ path: "report.md", size: 3 }],
    });
    expect(material).toContain("report.md");
    expect(material).toMatch(/download/i);
  });
});

describe("a bot's cloud computer", () => {
  it("runs commands, keeps files for the next conversation and keeps bots apart", async () => {
    const driver = new LocalWorkspaceDriver();
    const kept = new Map<string, string>();
    const files = (bot: string) => ({
      load: async () => kept.get(bot) ?? null,
      save: async (archive: string) => {
        kept.set(bot, archive);
        return true;
      },
    });
    const steps: string[] = [];
    const first = await runComputer({
      driver,
      workspaceId: "ws-test",
      botId: "bot-a",
      files: files("bot-a"),
      plan: scripted([
        'echo "Hallo aus dem Cloud-Computer" > notiz.txt && python3 -c "print(6 * 7)"',
      ]),
      onStep: (step) => steps.push(step.output),
    });
    expect(first.error).toBeNull();
    expect(first.steps).toHaveLength(1);
    expect(first.steps[0]!.exitCode).toBe(0);
    expect(first.steps[0]!.output).toContain("42");
    expect(steps).toEqual([first.steps[0]!.output]);
    // Releasing packs the folder and deletes the machine (no snapshot).
    await first.release();
    expect(kept.get("bot-a")?.length ?? 0).toBeGreaterThan(0);

    // Next conversation, same bot, a fresh machine: the file is back.
    const second = await runComputer({
      driver,
      workspaceId: "ws-test",
      botId: "bot-a",
      files: files("bot-a"),
      plan: scripted(["cat notiz.txt && ls"]),
    });
    expect(second.steps[0]!.output).toContain("Hallo aus dem Cloud-Computer");
    await second.release();

    // Another bot has its own folder and does not see it.
    const other = await runComputer({
      driver,
      workspaceId: "ws-test",
      botId: "bot-b",
      files: files("bot-b"),
      plan: scripted(["cat notiz.txt"]),
    });
    expect(other.steps[0]!.exitCode).not.toBe(0);
    await other.release();
  });

  it.each(["missing", "damaged"])(
    "does not mark a %s archive restored when loading fails",
    async (mode) => {
      const driver = new LocalWorkspaceDriver();
      const machine = await driver.create();
      try {
        const files = {
          load: async () => {
            if (mode === "missing") throw new Error("storage_unavailable");
            return Buffer.from("broken").toString("base64");
          },
          save: vi.fn(async () => true),
        };
        await expect(restoreFolder(machine, files)).rejects.toThrow();
        expect(await machine.readFile(".osirus/restored")).toBeNull();
        await restoreFolder(machine, { ...files, load: async () => null });
        expect(await machine.readFile(".osirus/restored")).toBeTruthy();
      } finally {
        await machine.stop();
      }
    },
  );

  it("preserves a file larger than command output on a new machine", async () => {
    const driver = new LocalWorkspaceDriver();
    const first = await driver.create();
    const second = await driver.create();
    let data: string | null = null;
    const files = {
      load: async () => data,
      save: async (encoded: string) => {
        data = encoded;
        return true;
      },
    };
    try {
      const original = await first.runCommand({
        cmd: "bash",
        args: [
          "-c",
          "mkdir work && head -c 420000 /dev/urandom > work/data && sha256sum work/data",
        ],
      });
      expect(original.exitCode).toBe(0);
      expect(await saveFolder(first, files)).toBe(true);
      await restoreFolder(second, files);
      const restored = await second.runCommand({
        cmd: "sha256sum",
        args: ["work/data"],
      });
      expect(restored.stdout).toEqual(original.stdout);
    } finally {
      await first.stop();
      await second.stop();
    }
  });

  it("leaves the live files intact if a save fails", async () => {
    const driver = new LocalWorkspaceDriver();
    const name = computerName("ws", "recovery");
    const run = await runComputer({
      driver,
      workspaceId: "ws",
      botId: "recovery",
      files: { load: async () => null, save: async () => false },
      plan: scripted(["printf test > result.txt"]),
    });
    const saved = await run.release();
    const machine = await driver.reattach(name);
    try {
      expect(await machine?.readFile("work/result.txt")).toBe("test");
      expect(saved).toBe(false);
    } finally {
      await machine?.destroy?.();
    }
  });

  it("releases a reattached machine after persisting its working directory", async () => {
    const driver = new LocalWorkspaceDriver();
    const name = computerName("ws", "resumed");
    const machine = await driver.create({ name });
    let data: string | null = null;
    const files = {
      load: async () => data,
      save: async (encoded: string) => {
        data = encoded;
        return true;
      },
    };
    await machine.writeFiles([
      { path: "work/reused.txt", content: "kept" },
      { path: "marker", content: "temporary" },
    ]);
    const run = await runComputer({
      driver,
      workspaceId: "ws",
      botId: "resumed",
      files,
      plan: scripted(["cat reused.txt"]),
    });
    expect(run.steps[0]?.output).toBe("kept");
    await run.release();
    const next = await openComputer(driver, name, undefined, files);
    try {
      expect(await next.readFile("work/reused.txt")).toBe("kept");
      expect(await next.readFile("marker")).toBeNull();
    } finally {
      await next.destroy?.();
    }
  });

  it("works through several steps, each seeing the earlier output", async () => {
    const driver = new LocalWorkspaceDriver();
    const seen: number[] = [];
    const plan: ComputerPlanner = async (steps) => {
      seen.push(steps.length);
      if (steps.length === 0)
        return { command: "printf 3 > n.txt", reason: "" };
      if (steps.length === 1)
        return { command: "echo $(( $(cat n.txt) * 14 ))", reason: "" };
      return null;
    };
    const run = await runComputer({
      driver,
      workspaceId: "w",
      botId: "multi",
      plan,
    });
    expect(seen).toEqual([0, 1, 2]);
    expect(run.steps.map((step) => step.output)).toEqual(["", "42"]);
    await run.release();
  });

  // Owner's request 2026-11-30: enough capacity for every bot. Install,
  // write, run, read the error, fix, run again, check: four steps cut real
  // work off half way.
  it("has room for real work: eight steps, a minute and a half per command", async () => {
    expect(COMPUTER_MAX_STEPS).toBe(8);
    expect(COMPUTER_COMMAND_SECONDS).toBe(90);
    const driver = new LocalWorkspaceDriver();
    const run = await runComputer({
      driver,
      workspaceId: "w",
      botId: "busy",
      plan: async (steps) => ({
        command: `echo ${steps.length + 1}`,
        reason: "",
      }),
    });
    expect(run.steps.map((step) => step.output)).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
    ]);
    await run.release();
  });

  // Owner's request 2026-12-04: a bot that builds files, folders and outputs
  // hands them over as artifacts, not only describes them.
  it("lists the files the run produced, from the machine itself", async () => {
    const driver = new LocalWorkspaceDriver();
    const run = await runComputer({
      driver,
      workspaceId: "w",
      botId: "builder",
      plan: async (steps) => {
        if (steps.length === 0)
          return {
            command:
              'mkdir -p out && echo "# Bericht" > report.md && printf "a,b\\n1,2\\n" > out/data.csv',
            reason: "Builds files",
          };
        return null;
      },
    });
    expect(run.error).toBeNull();
    const paths = run.files.map((file) => file.path).sort();
    expect(paths).toEqual(["out/data.csv", "report.md"]);
    const report = run.files.find((file) => file.path === "report.md");
    expect(report?.size).toBeGreaterThan(0);
    await run.release();
  });

  it("offers no artifacts when the run built nothing", async () => {
    const driver = new LocalWorkspaceDriver();
    const run = await runComputer({
      driver,
      workspaceId: "w",
      botId: "idle",
      plan: async () => ({ command: "echo hello", reason: "" }),
    });
    expect(run.files).toEqual([]);
    await run.release();
  });

  it("starts no step it could not finish in time, and the planner knows when", async () => {
    const driver = new LocalWorkspaceDriver();
    const deadlines: number[] = [];
    // Each planning call takes 0.6 s; a step starts only with 10 s left.
    const plan: ComputerPlanner = async (_steps, context) => {
      deadlines.push(context!.deadline);
      await new Promise((resolve) => setTimeout(resolve, 600));
      return { command: "echo hi", reason: "" };
    };
    const started = Date.now();
    // 11 s: after two steps less than 10 s are left, so no third starts.
    const run = await runComputer({
      driver,
      workspaceId: "w",
      botId: "late",
      plan,
      budgetMs: 11_000,
    });
    expect(run.steps).toHaveLength(2);
    expect(new Set(deadlines).size).toBe(1);
    expect(deadlines[0]! - started).toBeGreaterThanOrEqual(10_900);
    expect(deadlines[0]! - started).toBeLessThanOrEqual(11_100);
    await run.release();
    // Too little time: no planning, no machine.
    const create = vi.spyOn(driver, "create");
    const none = await runComputer({
      driver,
      workspaceId: "w",
      botId: "none",
      plan,
      budgetMs: 5_000,
    });
    expect(none.steps).toEqual([]);
    expect(deadlines).toHaveLength(2);
    expect(create).not.toHaveBeenCalled();
  });

  it("cuts a command's own limit to what is left of the phase", () => {
    expect(stepCommand(30).args[1]).toContain("timeout -k 2 30 bash");
    expect(stepCommand(30).seconds).toBe(30);
    expect(stepCommand(10_000).seconds).toBe(COMPUTER_COMMAND_SECONDS);
    expect(stepCommand(0).seconds).toBe(1);
  });

  it("shows the planner every step, the latest in full", () => {
    const step = (index: number) => ({
      command: `cat > main.py <<'EOF'\n${"x = 1\n".repeat(400)}EOF\npython3 main.py # ${index}`,
      reason: "",
      exitCode: index === 7 ? 1 : 0,
      output: `${"log line\n".repeat(800)}RESULT-${index}`,
      durationMs: 10,
    });
    const steps = Array.from({ length: 8 }, (_, index) => step(index));
    const [, user] = computerPlanMessages({
      botName: "B",
      message: "m",
      steps,
    });
    const text = String(user!.content);
    for (let index = 0; index < 8; index += 1)
      expect(text).toContain(`Step ${index + 1}:`);
    // The latest error is there in full; the whole stays readable.
    expect(text).toContain("RESULT-7");
    expect(text).toContain("[exit 1]");
    expect(text.length).toBeLessThan(30_000);
  });

  it("does not start a machine when the planner needs none", async () => {
    const driver = new LocalWorkspaceDriver();
    const create = vi.spyOn(driver, "create");
    const run = await runComputer({
      driver,
      workspaceId: "w",
      botId: "idle",
      plan: scripted([]),
    });
    expect(run.steps).toEqual([]);
    expect(create).not.toHaveBeenCalled();
  });

  it("reports an unconfigured host instead of running anything", async () => {
    const plan = vi.fn(scripted(["echo hi"]));
    const run = await runComputer({
      driver: new UnconfiguredSandbox("no token") as SandboxDriver,
      workspaceId: "w",
      botId: "b",
      plan,
    });
    expect(run.error).toBe("not_configured");
    expect(plan).not.toHaveBeenCalled();
  });

  it("keeps the command out of the shell line (a file, not an argument)", async () => {
    const driver = new LocalWorkspaceDriver();
    const run = await runComputer({
      driver,
      workspaceId: "w",
      botId: "quote",
      plan: scripted([`echo 'it'"'"'s fine'; echo "$((2 + 2))"`]),
    });
    expect(run.steps[0]!.output).toBe("it's fine\n4");
    await run.release();
  });
});

describe("a bot computer's machine", () => {
  it("is never persistent: Osirus keeps the folder, not a VM snapshot", async () => {
    const { openComputer } = await import("../src/lib/agents/bot-computer");
    const calls: Array<{ name?: string; persistent?: boolean }> = [];
    const driver = {
      id: "test",
      availability: () => ({ configured: true, driver: "test", reason: "" }),
      reattach: async () => null,
      create: async (input: { name?: string; persistent?: boolean }) => {
        calls.push({ name: input.name, persistent: input.persistent });
        return {
          sandboxId: "fresh",
          readFile: async () => null,
          writeFiles: async () => undefined,
          runCommand: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
        };
      },
    } as unknown as SandboxDriver;
    const machine = await openComputer(driver, "osirus-pc-x", undefined, {
      load: async () => null,
      save: async () => true,
    });
    expect(machine.sandboxId).toBe("fresh");
    expect(calls).toEqual([{ name: "osirus-pc-x", persistent: undefined }]);
  });

  it("takes a fresh machine when the one found under its name is gone", async () => {
    const { openComputer, machineGone } =
      await import("../src/lib/agents/bot-computer");
    const gone = Object.assign(
      new Error("Status code 404 is not ok: Vercel Sandbox not found."),
      { response: { status: 404 } },
    );
    expect(machineGone(gone)).toBe(true);
    expect(machineGone(new Error("network down"))).toBe(false);
    const created: string[] = [];
    const driver = {
      id: "test",
      availability: () => ({ configured: true, driver: "test", reason: "" }),
      reattach: async () => ({
        sandboxId: "deleted",
        readFile: async () => {
          throw gone;
        },
      }),
      create: async (input: { name?: string }) => {
        created.push(input.name ?? "");
        return {
          sandboxId: "fresh",
          readFile: async () => null,
          writeFiles: async () => undefined,
          runCommand: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
        };
      },
    } as unknown as SandboxDriver;
    const machine = await openComputer(driver, "osirus-pc-z");
    expect(machine.sandboxId).toBe("fresh");
    expect(created).toEqual(["osirus-pc-z"]);
  });

  it("does not hide failures to start", async () => {
    const { openComputer } = await import("../src/lib/agents/bot-computer");
    const driver = {
      id: "test",
      availability: () => ({ configured: true, driver: "test", reason: "" }),
      create: async () => {
        throw new Error("network down");
      },
    } as unknown as SandboxDriver;
    await expect(openComputer(driver, "osirus-pc-y")).rejects.toThrow(
      "network down",
    );
  });
});

// Owner's request 2026-12-06: a real cloud computer with internet for the
// bots (paid plans and owners); the free plan keeps the package registries.
describe("a bot computer's network", () => {
  const fakeMachine = (setNetwork?: (network: unknown) => Promise<void>) => ({
    sandboxId: "existing",
    readFile: async () => "",
    writeFiles: async () => undefined,
    runCommand: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    ...(setNetwork ? { setNetwork } : {}),
  });

  it("opens a new machine with the whole internet on a paid plan", async () => {
    // Arrange
    const { openComputer } = await import("../src/lib/agents/bot-computer");
    const created: Array<{ internet?: boolean; allowedDomains?: string[] }> =
      [];
    const driver = {
      id: "test",
      availability: () => ({ configured: true, driver: "test", reason: "" }),
      reattach: async () => null,
      create: async (input: {
        internet?: boolean;
        allowedDomains?: string[];
      }) => {
        created.push({
          internet: input.internet,
          allowedDomains: input.allowedDomains,
        });
        return fakeMachine();
      },
    } as unknown as SandboxDriver;

    // Act
    await openComputer(driver, "osirus-pc-a", undefined, undefined, "internet");
    await openComputer(
      driver,
      "osirus-pc-b",
      undefined,
      undefined,
      "registries",
    );

    // Assert
    expect(created[0]?.internet).toBe(true);
    expect(created[1]?.internet).toBe(false);
    expect(created[1]?.allowedDomains).toEqual([
      "pypi.org",
      "files.pythonhosted.org",
      "registry.npmjs.org",
    ]);
  });

  it("switches an existing machine to the plan's network, and the file views leave it", async () => {
    // Arrange
    const { openComputer } = await import("../src/lib/agents/bot-computer");
    const switched: unknown[] = [];
    const machine = fakeMachine(async (network) => {
      switched.push(network);
    });
    const driver = {
      id: "test",
      availability: () => ({ configured: true, driver: "test", reason: "" }),
      reattach: async () => machine,
      create: async () => {
        throw new Error("must reuse the machine");
      },
    } as unknown as SandboxDriver;

    // Act: a chat on a paid plan, then the file view (no network given).
    await openComputer(driver, "osirus-pc-c", undefined, undefined, "internet");
    await openComputer(driver, "osirus-pc-c");

    // Assert
    expect(switched).toEqual([{ internet: true }]);
  });

  it("tells the planner what the network reaches", () => {
    const text = (network: "internet" | "registries") =>
      computerPlanMessages({
        botName: "Ada",
        message: "Lade die Startseite von example.com herunter",
        steps: [],
        network,
      })
        .map((message) => message.content)
        .join("\n");
    expect(text("internet")).toMatch(/the whole internet/);
    expect(text("registries")).toMatch(/only the package registries/);
  });

  it("is asked for web work too", () => {
    expect(computerWorthwhile("Lade die Webseite example.com herunter")).toBe(
      true,
    );
    expect(computerWorthwhile("Klon das Repo und zähl die Zeilen")).toBe(true);
    expect(computerWorthwhile("Hol die Daten von der API")).toBe(true);
    expect(computerWorthwhile("Wie geht es dir?")).toBe(false);
  });
});
it("distinguishes a timed out command from a crash in local answers", () => {
  expect(
    computerFallback([
      {
        command: "sleep 20",
        reason: "Wartet.",
        exitCode: null,
        output: "timed out after 10s",
        durationMs: 10000,
      },
    ]),
  ).toContain("Zeitlimit erreicht");
});
