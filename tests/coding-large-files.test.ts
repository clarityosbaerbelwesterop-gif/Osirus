import { afterEach, describe, expect, it } from "vitest";
import { workspaceTools } from "../src/lib/coding/tools";
import { CodingWorkspace, initRepository } from "../src/lib/coding/workspace";
import { LocalWorkspaceDriver } from "../src/lib/sandbox/local";
import type { SandboxHandle } from "../src/lib/sandbox/driver";
import { bothWays } from "./helpers/workbench";

// Until 2026-12-22 every read went through a log that keeps the last 20,000
// characters. An edit wrote that remainder back: a file of 50 KB lost its
// first 30 KB with the first edit.

const machines: SandboxHandle[] = [];
afterEach(async () => {
  for (const machine of machines.splice(0)) await machine.destroy?.();
});

async function repository(files: Record<string, string>) {
  const machine = await new LocalWorkspaceDriver().create();
  machines.push(machine);
  const workspace = new CodingWorkspace(machine);
  await initRepository(
    workspace,
    Object.entries(files).map(([path, content]) => ({ path, content })),
  );
  const tools = workspaceTools(
    async () => workspace,
    () => [],
  );
  const use = async <T>(id: string, input: Record<string, unknown>) =>
    (await tools
      .find((tool) => tool.id === id)!
      .run(input, {
        runId: "run",
        stageId: "stage",
        armId: "coding",
        organizationId: "organization",
        workspaceId: "workspace",
      })) as T;
  const stored = (path: string) => machine.readFile(`repo/${path}`);
  return { workspace, use, stored };
}

const numbered = (count: number, text = "export const value") =>
  Array.from({ length: count }, (_, index) => `${text}${index} = ${index};`);

bothWays(() => {
  describe("an edit", () => {
    it("in a large file changes its line and keeps all others", async () => {
      // Arrange
      const lines = numbered(2_000);
      const { use, stored } = await repository({
        "src/large.ts": `${lines.join("\n")}\n`,
      });

      // Act
      await use("workspace.replace", {
        path: "src/large.ts",
        search: lines[1_990],
        replacement: "export const value1990 = null;",
      });

      // Assert
      expect(await stored("src/large.ts")).toBe(
        `${lines.with(1_990, "export const value1990 = null;").join("\n")}\n`,
      );
    });

    it("leaves other text that looks like a credential as it is", async () => {
      const readme = `Clone https://user:example@git.example.com/x\nKey: ghp_${"a".repeat(36)}\nVersion 1\n`;
      const { workspace, use, stored } = await repository({
        "README.md": readme,
      });

      await use("workspace.replace", {
        path: "README.md",
        search: "Version 1",
        replacement: "Version 2",
      });

      expect(await stored("README.md")).toBe(
        readme.replace("Version 1", "Version 2"),
      );
      // What the agent reads stays redacted.
      expect(await workspace.read("README.md")).not.toContain("ghp_a");
    });

    it("keeps the byte order mark of a file", async () => {
      const { use, stored } = await repository({
        "a.cs": "\uFEFFclass A {}\n",
      });

      await use("workspace.replace", {
        path: "a.cs",
        search: "class A",
        replacement: "class B",
      });

      expect(await stored("a.cs")).toBe("\uFEFFclass B {}\n");
    });

    it("is refused in a file that is not text", async () => {
      // Arrange: Latin-1 text. Read as UTF-8 its umlaut is lost for good.
      const { workspace, use } = await repository({ "a.txt": "x" });
      await workspace.exec("node", [
        "-e",
        `require("fs").writeFileSync("old.txt", Buffer.from("Gr\\u00fc\\u00dfe\\n", "latin1"))`,
      ]);

      // Act
      const edit = use("workspace.replace", {
        path: "old.txt",
        search: "e",
        replacement: "E",
      });

      // Assert
      await expect(edit).rejects.toThrow("binary_file");
    });
  });

  describe("a large file", () => {
    type Page = {
      content: string;
      lines?: string;
      note?: string;
      next?: string;
    };

    it("is read from its first line, in pages that add up to all of it", async () => {
      // Arrange
      const text = `${numbered(1_500, "// Größe").join("\n")}\n`;
      const { use } = await repository({ "src/large.ts": text });

      // Act: read on as each page says.
      const pages: Page[] = [];
      for (let fromLine: number | undefined = 1; fromLine;) {
        const page: Page = await use("workspace.read", {
          path: "src/large.ts",
          fromLine,
        });
        pages.push(page);
        fromLine =
          Number(page.next?.match(/fromLine: (\d+)/)?.[1]) || undefined;
      }

      // Assert
      expect(pages.length).toBeGreaterThan(1);
      expect(pages[0]!.lines).toMatch(/^1-\d+ of 1500$/);
      expect(pages.map((page) => page.content).join("")).toBe(text);
    });

    it("moves on when one line is longer than a page", async () => {
      const { use } = await repository({
        "app.min.js": `${"a".repeat(90_000)}\nlast line`,
      });

      const page = await use<Page>("workspace.read", { path: "app.min.js" });

      expect(page.content).toHaveLength(20_000);
      expect(page.note).toContain("Its end is missing");
      expect(page.next).toBe("Read on with fromLine: 2");
    });
  });

  it("a small file is read whole, without page marks", async () => {
    const { use } = await repository({ "a.txt": "one\ntwo\n" });

    expect(await use("workspace.read", { path: "a.txt" })).toEqual({
      path: "a.txt",
      content: "one\ntwo\n",
      bytes: 8,
    });
  });

  it("a repository with long paths is listed whole", async () => {
    // Arrange: more than 20,000 characters of paths.
    const folder = "packages/a-package-with-a-long-name/src/components";
    const files = Object.fromEntries(
      numbered(500, "part").map((_, index) => [
        `${folder}/part-${index}.ts`,
        "x",
      ]),
    );
    const { workspace } = await repository({ ...files, "package.json": "{}" });

    // Act
    const listed = await workspace.tree(".", 8, { filesOnly: true });

    // Assert
    expect(listed).toHaveLength(501);
    expect(listed).toContain("package.json");
  });

  it("a large diff starts with its first change", async () => {
    // Arrange
    const lines = numbered(1_500);
    const { workspace } = await repository({
      "a-first.ts": "export {};\n",
      "b-large.ts": lines.join("\n"),
    });

    // Act
    await workspace.write("a-first.ts", "export const first = true;\n");
    await workspace.write(
      "b-large.ts",
      lines.map((line) => `${line} //`).join("\n"),
    );
    const { patch } = await workspace.diff();

    // Assert
    expect(patch.length).toBeGreaterThan(20_000);
    expect(patch.startsWith("diff --git a/a-first.ts b/a-first.ts")).toBe(true);
  });

  it("a search with many long matches returns the first of them, readable", async () => {
    // Arrange
    const { use } = await repository({
      "bundle.js": numbered(300, `needle ${"x".repeat(900)} `).join("\n"),
    });

    // Act
    const result = await use<{ matches: string[]; more?: string }>(
      "workspace.search",
      { text: "needle" },
    );

    // Assert: grep reports at most 20 matches of one file.
    expect(result.matches).toHaveLength(20);
    expect(result.matches[0]).toMatch(/^bundle\.js:1:needle x+$/);
    expect(result.matches[0]!.length).toBeLessThanOrEqual(400);
  });
});
