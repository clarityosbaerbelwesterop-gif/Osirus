import { access, symlink } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import config from "../next.config";
import { CodingWorkspace, initRepository } from "../src/lib/coding/workspace";
import type { CommandResult, SandboxHandle } from "../src/lib/sandbox/driver";
import { LocalWorkspaceDriver } from "../src/lib/sandbox/local";
import { bothWays } from "./helpers/workbench";

// The workbench does a workspace's file work in one call each. Nothing may
// depend on it: a workspace without it, or a machine it does not run on,
// works as before.

type Call = Parameters<SandboxHandle["runCommand"]>[0];
type Intercept = (call: Call) => Partial<CommandResult> | null;

const machines: SandboxHandle[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const machine of machines.splice(0)) await machine.destroy?.();
});

/** A workspace on the local driver that counts its calls. */
async function open(
  files: Record<string, string>,
  intercept: Intercept = () => null,
) {
  const machine = await new LocalWorkspaceDriver().create();
  machines.push(machine);
  const inside = machine as unknown as {
    resolveInside(path: string): Promise<string>;
  };
  let calls: string[] = [];
  const handle = new Proxy(machine, {
    get(target, property, receiver) {
      if (property === "runCommand")
        return async (call: Call) => {
          calls.push(call.cmd);
          const instead = intercept(call);
          if (!instead) return target.runCommand(call);
          return {
            command: call.cmd,
            exitCode: 0,
            stdout: "",
            stderr: "",
            durationMs: 1,
            ...instead,
          };
        };
      if (property === "writeFiles")
        return (...args: Parameters<SandboxHandle["writeFiles"]>) => {
          calls.push(`upload ${args[0].map((file) => file.path).join(" ")}`);
          return target.writeFiles(...args);
        };
      // What Vercel Sandbox does with detached: true.
      if (property === "startBackground")
        return async ({ cmd, args, cwd }: Call) => {
          calls.push(`start ${cmd}`);
          spawn(cmd, args ?? [], {
            cwd: await inside.resolveInside(cwd ?? "."),
            detached: true,
            stdio: "ignore",
          }).unref();
        };
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const workspace = new CodingWorkspace(handle);
  await initRepository(
    workspace,
    Object.entries(files).map(([path, content]) => ({ path, content })),
  );
  const made = async (work: () => Promise<unknown>) => {
    calls = [];
    await work();
    return calls;
  };
  return { workspace, machine, root: await inside.resolveInside("repo"), made };
}

const FILES = { "src/a.ts": "export const a = 1;\n", "b.md": "# Größe\n" };

describe("with the workbench", () => {
  it("every step of the agent is one call", async () => {
    // Arrange
    const { workspace, made } = await open(FILES);
    await workspace.bench.install();

    // Act and assert
    const steps: Record<string, () => Promise<unknown>> = {
      read: () => workspace.readPage("src/a.ts"),
      edit: () => workspace.replace("src/a.ts", "a = 1", "a = 2"),
      write: () => workspace.write("new/c.ts", "export {};\n"),
      list: () => workspace.tree("."),
      search: () => workspace.search("export"),
      diff: () => workspace.diff(),
      "read many": () => workspace.readMany(["src/a.ts", "b.md"], 1_000),
    };
    for (const [name, step] of Object.entries(steps))
      expect(await made(step), name).toEqual(["env"]);
    // A command: started and waited for at the same moment.
    const run = () =>
      workspace.runJob("node", ["-p", "6 * 7"], { key: "stage" });
    await workspace.awaitInstall();
    expect((await made(run)).sort()).toEqual(["env", "start env"]);
    expect(workspace.log.at(-1)).toMatchObject({ exitCode: 0, stdout: "42\n" });
  });

  it("a workspace that does not have the program gets it with the first call", async () => {
    const { workspace, made } = await open(FILES);

    const first = await made(() => workspace.read("b.md"));
    const second = await made(() => workspace.read("b.md"));

    expect(first).toEqual([
      "env",
      expect.stringMatching(/^upload \.osirus\/workbench-[0-9a-f]{12}$/),
      "env",
    ]);
    expect(second).toEqual(["env"]);
  });

  it("the program is no change to the repository", async () => {
    const { workspace } = await open(FILES);
    await workspace.read("b.md");

    expect(await workspace.gitStatus()).toBe("");
  });

  it("a file too long for one argument is written whole", async () => {
    const { workspace, machine } = await open(FILES);
    const long = "Zeile mit Größe\n".repeat(20_000);

    await workspace.write("long.txt", long);

    expect(await machine.readFile("repo/long.txt")).toBe(long);
  });
});

describe("where the program does not run", () => {
  it("the plain commands do the work, and it is not tried again", async () => {
    // Arrange: a machine of another kind.
    const { workspace, made } = await open(FILES, ({ cmd }) =>
      cmd === "env" ? { exitCode: 126, stderr: "Exec format error" } : null,
    );

    // Act
    await workspace.replace("src/a.ts", "a = 1", "a = 2");

    // Assert
    expect(await workspace.read("src/a.ts")).toBe("export const a = 2;\n");
    expect(await workspace.search("Größe")).toEqual(["b.md:1:# Größe"]);
    expect(await made(() => workspace.diff())).not.toContain("env");
    await workspace.runJob("node", ["-p", "6 * 7"], { key: "stage" });
    expect(workspace.log.at(-1)).toMatchObject({ exitCode: 0, stdout: "42\n" });
  });

  it.each([
    ["no JSON", "Segmentation fault"],
    ["another shape", '{"version":1,"results":[{"ok":{"content":7}}]}'],
    ["too few answers", '{"version":1,"results":[]}'],
  ])("an answer with %s is not believed", async (_name, stdout) => {
    const { workspace } = await open(FILES, ({ cmd }) =>
      cmd === "env" ? { stdout } : null,
    );

    // A read is done again. A change may have happened: that is said.
    expect(await workspace.read("b.md")).toBe("# Größe\n");
    await expect(workspace.replace("b.md", "Größe", "x")).rejects.toThrow(
      "workspace_change_unconfirmed",
    );
  });
});

bothWays(() => {
  it("refusals use the same words", async () => {
    const { workspace, root } = await open({ ...FILES, "c.txt": "x x" });
    await symlink("/etc", join(root, "out"));
    await symlink("b.md", join(root, "link.md"));
    const refusal = (work: Promise<unknown>) =>
      work.then(
        () => "done",
        (error: Error) => error.message.split(":")[0],
      );

    expect(await refusal(workspace.read("../secret"))).toBe(
      "path_outside_repository",
    );
    expect(await refusal(workspace.write(".git/hooks/x", ""))).toBe(
      "path_outside_repository",
    );
    expect(await refusal(workspace.read("out/passwd"))).toBe(
      "path_escapes_repository",
    );
    expect(await refusal(workspace.write("link.md", ""))).toBe(
      "refusing_to_write_through_symlink",
    );
    expect(await refusal(workspace.replace("c.txt", "x", "y"))).toBe(
      "search_text_not_unique",
    );
    expect(await refusal(workspace.replace("c.txt", "z", "y"))).toBe(
      "search_text_not_found",
    );
    expect(await refusal(workspace.read("missing.txt"))).toBe("read_failed");
  });

  it("what looks like a credential is redacted, also where a line is cut", async () => {
    const key = `ghp_${"a".repeat(36)}`;
    const { workspace } = await open({ "k.txt": "", "b.md": "" });
    // Cut at 400 characters, the key would show its first half.
    const line = `find ${"x".repeat(375)}${key}`;
    await workspace.write("k.txt", line);

    expect(await workspace.read("k.txt")).not.toContain("ghp_");
    expect((await workspace.search("find")).join()).not.toContain("ghp_");
    expect((await workspace.diff()).patch).not.toContain("ghp_");
    const page = await workspace.readPage("k.txt", { maxChars: 395 });
    expect(page.content).not.toContain("ghp_");
  });

  it("a command that fails or does not exist reports it", async () => {
    const { workspace } = await open(FILES);
    const run = (cmd: string, args: string[]) =>
      workspace.runJob(cmd, args, { key: "stage" });

    expect(
      await run("node", ["-e", "console.error('no'); process.exit(3)"]),
    ).toMatchObject({ exitCode: 3, stderr: "no\n" });
    expect(await run("no-such-command", [])).toMatchObject({ exitCode: 127 });
  });
});

it("the deployed functions carry the program", async () => {
  const shipped = config.outputFileTracingIncludes?.["/api/**"] ?? [];

  expect(shipped).toContain("./native/workbench/dist/workbench");
  for (const file of shipped) await access(file);
});
