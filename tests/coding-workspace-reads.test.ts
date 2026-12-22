import { afterEach, describe, expect, it } from "vitest";
import { WorkspaceSession } from "../src/lib/coding/session";
import { MemoryWorkspaceStore } from "../src/lib/coding/store";
import { workspaceTools } from "../src/lib/coding/tools";
import type { SandboxDriver, SandboxHandle } from "../src/lib/sandbox/driver";
import { LocalWorkspaceDriver } from "../src/lib/sandbox/local";
import { bothWays } from "./helpers/workbench";

// In production every call to a workspace is a request of about 150 ms. A
// workspace used to read up to 120 source files, two calls each, when it
// opened, at the start and end of every slice and after every edit, for a
// model of the code that most runs never ask for.

const SOURCES = Array.from({ length: 30 }, (_, index) => ({
  path: `src/part-${index}.ts`,
  content: `export function part${index}() {\n  return ${index};\n}\n`,
}));
const FILES = [
  {
    path: "package.json",
    content: JSON.stringify({ name: "demo", scripts: { test: "node --test" } }),
  },
  ...SOURCES,
];

/** The local driver, with every command it was asked to run. */
class RecordingDriver implements SandboxDriver {
  readonly id = "recording";
  readonly commands: string[] = [];
  private readonly local = new LocalWorkspaceDriver();

  availability() {
    return { configured: true as const, driver: this.id, reason: "test" };
  }

  async create(input: Parameters<SandboxDriver["create"]>[0]) {
    return this.recorded(await this.local.create(input));
  }

  /** The source files read since the last call. */
  sourcesRead() {
    return this.commands
      .splice(0)
      .flatMap((command) =>
        command.startsWith("head ")
          ? [command]
          : (command.match(/"op":"(?:read|page)","path":"[^"]+"/g) ?? []),
      )
      .filter((read) => read.includes("src/part-"));
  }

  private recorded(handle: SandboxHandle): SandboxHandle {
    return new Proxy(handle, {
      get: (target, property, receiver) => {
        if (property === "runCommand")
          return (input: Parameters<SandboxHandle["runCommand"]>[0]) => {
            this.commands.push([input.cmd, ...(input.args ?? [])].join(" "));
            return target.runCommand(input);
          };
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }
}

const sessions: WorkspaceSession[] = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.destroy();
});

async function opened(worldModel?: boolean) {
  const driver = new RecordingDriver();
  const store = new MemoryWorkspaceStore();
  const { session } = await WorkspaceSession.open({
    driver,
    store,
    runId: crypto.randomUUID(),
    fixture: FILES,
    install: false,
    worldModel,
  });
  sessions.push(session);
  return { driver, store, session };
}

const names = async (session: WorkspaceSession) =>
  (await session.worldModel())!.symbols.map(({ name }) => name);

bothWays(() => {
  describe("the source files of a workspace", () => {
    it("are not read when it opens, is reattached or notes an edit", async () => {
      // Open
      const { driver, store, session } = await opened();
      expect(driver.sourcesRead()).toEqual([]);

      // Reattach, as every stage and every slice does
      const later = await WorkspaceSession.attach(
        session.workspace.handle,
        { ...session.record, softwareWorldModel: null },
        store,
      );
      expect(driver.commands).toEqual([]);

      // Edit
      await later.workspace.write("src/part-1.ts", "export {};\n");
      await later.refresh();
      expect(driver.sourcesRead()).toEqual([]);
      expect(later.record.diff).toContain("src/part-1.ts");
    });

    it("are read once when tools ask where something is defined", async () => {
      // Arrange
      const { driver, session } = await opened();
      driver.commands.length = 0;
      const navigate = workspaceTools(
        async () => session.workspace,
        () => session.commands,
        () => undefined,
        { worldModel: () => session.worldModel() },
      ).find((tool) => tool.id === "workspace.navigate")!;
      const definition = async (symbol: string) =>
        JSON.stringify(
          await navigate.run(
            { op: "find_definition", symbol },
            {
              runId: "run",
              stageId: "stage",
              armId: "coding",
              organizationId: "organization",
              workspaceId: "workspace",
            },
          ),
        );

      // Act: two questions at the same time.
      const answers = await Promise.all([
        definition("part3"),
        definition("part7"),
      ]);

      // Assert
      expect(answers[0]).toContain("src/part-3.ts");
      expect(answers[1]).toContain("src/part-7.ts");
      expect(driver.sourcesRead()).toHaveLength(SOURCES.length);
    });

    it("are read again for the first question after an edit", async () => {
      // Arrange
      const { session } = await opened();
      expect(await names(session)).toContain("part1");

      // Act
      await session.workspace.write(
        "src/part-1.ts",
        "export function renamed() {}\n",
      );
      await session.refresh();

      // Assert
      expect(await names(session)).toContain("renamed");
      expect(await names(session)).not.toContain("part1");
    });

    it("are read at once for a policy that starts from the model", async () => {
      const { session } = await opened(true);

      expect(
        session.record.softwareWorldModel?.symbols.map(({ name }) => name),
      ).toContain("part3");
    });
  });

  it("refreshes asked for while one runs share the next one, which sees the last edit", async () => {
    // Arrange
    const { driver, session } = await opened();
    driver.commands.length = 0;

    // Act: an edit while a refresh runs, then ten that do not wait.
    const running = session.refresh();
    await session.workspace.write("src/part-1.ts", "export const last = 1;\n");
    const asked = Array.from({ length: 10 }, () => session.refresh());
    await Promise.all([running, ...asked]);

    // Assert: the one that ran, one more, and one after that at most.
    expect(
      driver.commands.filter((command) =>
        /diff --stat$|"op":"diff"/.test(command),
      ).length,
    ).toBeLessThanOrEqual(3);
    expect(session.record.diff).toContain("+export const last = 1;");
  });
});
