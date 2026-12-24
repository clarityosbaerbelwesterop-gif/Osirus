import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validBranchName } from "@/lib/coding/delivery";
import { ENGINE_ENV_PREFIX, ENGINE_UPSTREAM as U } from "@/lib/engine/brand";
import {
  changedFiles,
  deliverable,
  deliveryBranch,
  deliveryTitle,
  verdictOf,
} from "@/lib/coding/deliver-run";
import { engineTask, relayChain } from "@/lib/engine/coding-engine";
import {
  ENGINE_PROMPT,
  ENGINE_VERSION,
  engineConfig,
  engineEnvironment,
  engineRules,
} from "@/lib/engine/config";
import { codeEngineMode } from "@/lib/engine/flag";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  END_ENGINE_SCRIPT,
  PREPARE_ENGINE_SCRIPT,
  engineConfigFolder,
  engineFolderManifest,
  engineProcessPattern,
  enginePaths,
  startEngine,
} from "@/lib/engine/host";
import type { SandboxHandle } from "@/lib/sandbox/driver";
import { resetGatewayModelCache } from "@/lib/gateway/models";
import { GatewayProvider } from "@/lib/gateway/provider";
import type { ModelProvider } from "@/lib/models/provider";
import {
  ToolApprovalRequired,
  ToolPermissionError,
} from "@/lib/tools/registry";

// How Osirus Code hands a run to the engine: the rules it gets from the
// permission switch, the models its grant names, the task it is sent, how
// Osirus's approvals answer it, and the branch and title its work is
// delivered under. The engine's own name appears in none of it.

const RUN_ID = "3f2a9c1e-7b6d-4e5f-8a9b-0c1d2e3f4a5b";
const saved = process.env.OPENROUTER_API_KEY;

beforeEach(() => {
  process.env.OPENROUTER_API_KEY = "or-key";
  resetGatewayModelCache();
});
afterEach(() => {
  if (saved === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = saved;
  resetGatewayModelCache();
});

describe("the engine switch", () => {
  const before = process.env.OSIRUS_CODE_ENGINE;
  afterEach(() => {
    if (before === undefined) delete process.env.OSIRUS_CODE_ENGINE;
    else process.env.OSIRUS_CODE_ENGINE = before;
  });

  it("is off unless it names who runs on the engine", () => {
    delete process.env.OSIRUS_CODE_ENGINE;
    expect(codeEngineMode()).toBe("off");

    process.env.OSIRUS_CODE_ENGINE = "owner";
    expect(codeEngineMode()).toBe("off");

    process.env.OSIRUS_CODE_ENGINE = " Owners ";
    expect(codeEngineMode()).toBe("owners");

    process.env.OSIRUS_CODE_ENGINE = "ALL";
    expect(codeEngineMode()).toBe("all");
  });

  it("never stops the app from starting, whatever it is set to", async () => {
    process.env.OSIRUS_CODE_ENGINE = "Owners!";
    vi.resetModules();

    await expect(import("@/lib/env")).resolves.toHaveProperty("env");
  });
});

describe("the engine's process", () => {
  const { bin } = enginePaths("/vercel/sandbox/repo");
  // pgrep -f matches an extended regular expression against each command
  // line; the pattern uses only what JavaScript reads the same way.
  const found = (pattern: string, commandLine: string) =>
    new RegExp(pattern).test(commandLine);

  it("is found by its command line", () => {
    expect(
      found(
        engineProcessPattern(bin),
        `${bin} serve --port 4310 --hostname 0.0.0.0`,
      ),
    ).toBe(true);
  });

  it("is never confused with the command that ends it", () => {
    const pattern = engineProcessPattern(bin);
    const ending = ["sh", "-c", END_ENGINE_SCRIPT, "sh", pattern].join(" ");

    expect(found(pattern, ending)).toBe(false);
  });

  it("is matched by its path's dots and pluses as themselves", () => {
    const pattern = engineProcessPattern("/srv/a.b/x+y");

    expect(found(pattern, "/srv/a.b/x+y serve")).toBe(true);
    expect(found(pattern, "/srv/aXb/xxy serve")).toBe(false);
  });
});

describe("the engine's configuration folder", () => {
  // Without it, the engine's first request installed a helper package and
  // checked every published version against security advisories: about a
  // minute at full CPU in which it answered nothing.
  const PLUGIN = `@${U}-ai/plugin`;

  function fakeSandbox() {
    const steps: string[][] = [];
    const handle: SandboxHandle = {
      sandboxId: "sbx",
      writeFiles: async () => undefined,
      readFile: async () => null,
      listFiles: async () => [],
      previewUrl: () => "https://engine.example",
      stop: async () => undefined,
      runCommand: async ({ cmd, args = [] }) => {
        steps.push([cmd, ...args]);
        const stdout =
          cmd === "pwd"
            ? "/vercel/sandbox/repo\n"
            : args[0] === "--version"
              ? `${ENGINE_VERSION}\n`
              : "";
        return { command: cmd, exitCode: 0, stdout, stderr: "", durationMs: 1 };
      },
      startBackground: async ({ cmd, args = [] }) => {
        steps.push(["start", cmd, ...args]);
      },
    };
    return { handle, steps };
  }

  const healthy = (async () =>
    Response.json({ healthy: true, version: ENGINE_VERSION })) as typeof fetch;

  it("is prepared before the engine starts, in the engine's own data folder", async () => {
    const { handle, steps } = fakeSandbox();

    await startEngine({
      handle,
      password: "pw",
      restart: true,
      config: () =>
        engineConfig({ relayBaseUrl: "https://relay.test/v1", token: "t" }),
      allowHosts: [],
      fetchImpl: healthy,
      sleep: async () => undefined,
    });

    const folder = engineConfigFolder(enginePaths("/vercel/sandbox/repo").data);
    const prepare = steps.findIndex(
      (step) => step[2] === PREPARE_ENGINE_SCRIPT && step[4] === folder,
    );
    const start = steps.findIndex((step) => step[0] === "start");
    expect(prepare).toBeGreaterThanOrEqual(0);
    expect(prepare).toBeLessThan(start);
  });

  it("declares the helper package installed, as the engine checks before installing", () => {
    const root = mkdtempSync(join(tmpdir(), "engine-folder-"));
    try {
      const folder = engineConfigFolder(root);
      const { packageJson, packageLock } = engineFolderManifest();

      execFileSync("sh", [
        "-c",
        PREPARE_ENGINE_SCRIPT,
        "sh",
        folder,
        packageJson,
        packageLock,
      ]);

      const declared = JSON.parse(
        readFileSync(join(folder, "package.json"), "utf8"),
      );
      const locked = JSON.parse(
        readFileSync(join(folder, "package-lock.json"), "utf8"),
      );
      expect(declared.dependencies).toEqual({ [PLUGIN]: ENGINE_VERSION });
      expect(locked.packages[""].dependencies).toEqual({
        [PLUGIN]: ENGINE_VERSION,
      });
      expect(statSync(join(folder, "node_modules")).isDirectory()).toBe(true);
      expect(readFileSync(join(folder, ".npmrc"), "utf8")).toContain(
        "audit=false",
      );
      expect(folder).toBe(`${root}/config/${U}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the engine's rules", () => {
  it("follow Osirus's decision for edits and commands, and always allow reading", () => {
    const rules = engineRules({ edit: "allow", bash: "ask" });

    expect(rules).toEqual(
      expect.arrayContaining([
        { permission: "read", pattern: "*", action: "allow" },
        { permission: "grep", pattern: "*", action: "allow" },
        { permission: "edit", pattern: "*", action: "allow" },
        { permission: "bash", pattern: "*", action: "ask" },
        { permission: "webfetch", pattern: "*", action: "ask" },
      ]),
    );
  });

  it("never let the engine search the web, leave the repository or repeat itself", () => {
    const rules = engineRules({ edit: "allow", bash: "allow" });

    for (const permission of ["websearch", "external_directory", "doom_loop"])
      expect(rules).toContainEqual({
        permission,
        pattern: "*",
        action: "deny",
      });
  });
});

describe("the engine's configuration", () => {
  it("sends every model call to the relay with the run's grant", () => {
    const config = engineConfig({
      relayBaseUrl: "https://osirus.test/api/relay/v1",
      token: "osr1_grant",
    });

    const provider = (
      config.provider as Record<
        string,
        { options: { baseURL: string; apiKey: string } }
      >
    ).osirus;
    expect(provider?.options).toMatchObject({
      baseURL: "https://osirus.test/api/relay/v1",
      apiKey: "osr1_grant",
    });
    expect(config.enabled_providers).toEqual(["osirus"]);
  });

  it("speaks as Osirus Code and never names the engine", () => {
    const config = engineConfig({ relayBaseUrl: "https://x.test", token: "t" });

    expect(ENGINE_PROMPT).toContain("Osirus");
    expect(ENGINE_PROMPT.toLowerCase()).not.toContain(U);
    expect(JSON.stringify(config.agent).toLowerCase()).not.toContain(U);
  });

  it("keeps the engine's files, password and update checks inside the sandbox", () => {
    const env = engineEnvironment({
      config: engineConfig({ relayBaseUrl: "https://x.test", token: "t" }),
      password: "pw",
      home: "/vercel/sandbox/.osirus-engine/home",
    });

    expect(env.XDG_DATA_HOME).toBe("/vercel/sandbox/.osirus-engine/home/data");
    expect(env[`${ENGINE_ENV_PREFIX}SERVER_PASSWORD`]).toBe("pw");
    expect(env[`${ENGINE_ENV_PREFIX}DISABLE_AUTOUPDATE`]).toBe("1");
    expect(env.CI).toBe("1");
    expect(env.HOME).toBeUndefined();
  });
});

describe("the models a run's grant names", () => {
  function provider(chain: string[] | null, model = "openrouter:acme/solo") {
    return {
      modelId: () => model,
      ...(chain ? { modelChain: async () => chain } : {}),
    } as unknown as ModelProvider;
  }

  it("are the role's chain, once each, without a person's own keys or unknown services", async () => {
    const chain = await relayChain(
      provider([
        "openrouter:acme/coder-70b",
        "openrouter:acme/coder-70b",
        "own-openai:gpt-6",
        "nowhere:model",
        "openrouter:acme/backup-8b",
      ]),
      "CODING",
    );

    expect(chain).toEqual([
      "openrouter:acme/coder-70b",
      "openrouter:acme/backup-8b",
    ]);
  });

  it("keep a model on the person's own key where the run has that key at hand", async () => {
    // The module as the engine sees it now (an earlier test reset modules).
    const { ownProviderSpec, withOwnProviders } =
      await import("@/lib/gateway/providers");
    const chain = await withOwnProviders(
      [ownProviderSpec("own-openai", "sk-own-person-key")],
      () => relayChain(provider(["own-openai:gpt-6"]), "CODING"),
    );

    expect(chain).toEqual(["own-openai:gpt-6"]);
  });

  it("are the role's model when the provider lists no chain", async () => {
    expect(await relayChain(provider(null), "CODING")).toEqual([
      "openrouter:acme/solo",
    ]);
  });

  it("are read without taking a turn from the role's models", async () => {
    const gateway = new GatewayProvider({
      ref: "openrouter:acme/run-model",
      roleRefs: {
        CODING: ["openrouter:acme/first", "openrouter:acme/second"],
      },
      fallbackRefs: [],
    });

    const first = await gateway.modelChain("CODING");
    const second = await gateway.modelChain("CODING");

    expect(first[0]).toBe("openrouter:acme/first");
    expect(second).toEqual(first);
    expect(gateway.modelId("CODING")).toBe("openrouter:acme/first");
  });
});

describe("the task the engine is sent", () => {
  const base = {
    objective: "Behebe den Fehler im Login.",
    repository: "acme/app",
    branch: "main",
    commands: [
      {
        id: "test",
        phase: "test" as const,
        cmd: "npm",
        args: ["test"],
        source: "package.json#scripts.test",
        network: false,
      },
    ],
    dialogue: [],
    delivers: true,
  };

  it("names the task, the repository, its commands and how the work is delivered", () => {
    const task = engineTask(base);

    expect(task).toContain("Aufgabe:\nBehebe den Fehler im Login.");
    expect(task).toContain("Repository: acme/app (Branch main)");
    expect(task).toContain("- test: npm test");
    expect(task).toContain(
      "öffnet Osirus aus deinen Änderungen einen Pull Request",
    );
  });

  it("carries the conversation so far, without repeating the task", () => {
    const task = engineTask({
      ...base,
      dialogue: [
        { role: "user", content: "Baue einen Login." },
        { role: "assistant", content: "Login gebaut, PR #3." },
        { role: "user", content: "Behebe den Fehler im Login." },
      ],
    });

    expect(task).toContain(
      "Bisheriger Verlauf dieser Unterhaltung:\nPerson: Baue einen Login.\nOsirus: Login gebaut, PR #3.",
    );
    expect(task.match(/Behebe den Fehler im Login\./g)).toHaveLength(1);
  });

  it("tells the engine not to push when nothing is delivered", () => {
    const task = engineTask({ ...base, repository: null, delivers: false });

    expect(task).toContain("Das Projekt liegt im aktuellen Ordner.");
    expect(task).toContain("Committe und pushe nicht.");
    expect(task).not.toContain("Pull Request");
  });
});

describe("Osirus's answer to a call the engine asks about", () => {
  it("waits while a person has not decided", () => {
    expect(verdictOf(new ToolApprovalRequired("workspace.run", {}))).toBe(
      "pending",
    );
  });

  it("carries what the person wrote when they turned it down", () => {
    expect(
      verdictOf(
        new ToolPermissionError(
          "workspace.run",
          "approval_rejected:Nimm lieber pnpm",
        ),
      ),
    ).toEqual({ rejected: "Nimm lieber pnpm" });
    expect(
      verdictOf(new ToolPermissionError("workspace.run", "approval_rejected")),
    ).toEqual({ rejected: null });
  });

  it("is a refusal when the workspace does not allow the call", () => {
    expect(
      verdictOf(new ToolPermissionError("workspace.run", "policy_denied")),
    ).toEqual({ denied: "policy_denied" });
  });

  it("is nothing for any other error", () => {
    expect(verdictOf(new Error("database down"))).toBeNull();
  });
});

describe("the delivered work", () => {
  it("goes to a new, valid branch named after the task and the run", () => {
    const branch = deliveryBranch(
      "Füge einen Dark-Mode-Schalter hinzu!",
      RUN_ID,
    );

    expect(branch).toBe("osirus/fuge-einen-dark-mode-schalter-hinzu-3f2a9c1e");
    expect(validBranchName(branch, "main")).toBeNull();
  });

  it("gets a valid branch even when the task has no letters to name it by", () => {
    const branch = deliveryBranch("???", RUN_ID);

    expect(branch).toBe("osirus/aenderungen-3f2a9c1e");
    expect(validBranchName(branch, "main")).toBeNull();
  });

  it("is titled with the task's first line", () => {
    expect(deliveryTitle("\n  Login reparieren\nDetails folgen")).toBe(
      "Login reparieren",
    );
    expect(deliveryTitle("x".repeat(300))).toHaveLength(120);
    expect(deliveryTitle("   ")).toBe("Änderungen von Osirus Code");
  });

  it("is delivered when the engine deleted a file by command", () => {
    const diff = [
      "diff --git a/src/old.ts b/src/old.ts",
      "deleted file mode 100644",
      "--- a/src/old.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-export const old = 1;",
      "",
    ].join("\n");

    expect(changedFiles(diff)).toEqual(["src/old.ts"]);
    expect(deliverable(diff, 0)).toBe(true);
  });

  it("is delivered when the engine wrote a new file by command", () => {
    // As the workspace session writes its diff: the patch, then new files.
    const diff = [
      "diff --git a/README.md b/README.md",
      "--- a/README.md",
      "+++ b/README.md",
      "@@ -1 +1,2 @@",
      " # App",
      "+ eine Zeile, die mit Plus und Leerzeichen beginnt",
      "",
      "# Untracked files",
      "+ docs/neu.md",
      "",
    ].join("\n");

    expect(changedFiles(diff)).toEqual(["README.md", "docs/neu.md"]);
    expect(deliverable("\n# Untracked files\n+ docs/neu.md\n", 0)).toBe(true);
  });

  it("is not delivered when an install only touched the lock file", () => {
    const diff = [
      "diff --git a/package-lock.json b/package-lock.json",
      "--- a/package-lock.json",
      "+++ b/package-lock.json",
      "@@ -1 +1 @@",
      '-  "lockfileVersion": 2,',
      '+  "lockfileVersion": 3,',
      "",
    ].join("\n");

    expect(deliverable(diff, 0)).toBe(false);
    // Unless the engine changed files itself.
    expect(deliverable(diff, 1)).toBe(true);
  });

  it("is not delivered when nothing changed", () => {
    expect(deliverable("", 3)).toBe(false);
  });
});
