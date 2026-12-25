import { afterEach, describe, expect, it } from "vitest";
import { CodingWorkspace, initRepository } from "../src/lib/coding/workspace";
import {
  CHANGES_PATH,
  changedWork,
  folderWork,
  MAX_FILE_BYTES,
  MAX_FILES,
  restoreChanges,
} from "../src/lib/cloud-agents/work-files";
import { LocalWorkspaceDriver } from "../src/lib/sandbox/local";
import type { SandboxHandle } from "../src/lib/sandbox/driver";

// A cloud agent's computer is deleted with its run. What it made has to come
// off it whole -- new files, binary files, deletions -- and go back on.

const handles: SandboxHandle[] = [];
afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.destroy?.();
});

async function workspaceWith(
  files: Array<{ path: string; content: string | Uint8Array }>,
) {
  const handle = await new LocalWorkspaceDriver().create();
  handles.push(handle);
  const workspace = new CodingWorkspace(handle);
  await initRepository(workspace, files);
  await workspace.markStart();
  return workspace;
}

const at = (path: string) => `repo/${path}`;
const PIXEL = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);
const START = [
  { path: "src/one.txt", content: "one\ntwo\nthree\n" },
  { path: "old.txt", content: "goes away\n" },
  { path: "package-lock.json", content: "{}\n" },
];

describe("the folder of a computer without a repository", () => {
  it("is kept whole, without what programs put there on their own", async () => {
    const workspace = await workspaceWith([]);
    await workspace.handle.writeFiles([
      { path: at("bericht/Übersicht 2026.md"), content: "# Bericht\n" },
      { path: at("grafik.png"), content: PIXEL },
      { path: at("leer.txt"), content: "" },
      { path: at("node_modules/paket/index.js"), content: "x" },
      { path: at("__pycache__/a.pyc"), content: "x" },
    ]);

    const work = await folderWork(workspace);

    expect(work.files.map((file) => file.path)).toEqual([
      "bericht/Übersicht 2026.md",
      "grafik.png",
      "leer.txt",
    ]);
    expect(work.files[1]!.content).toEqual(Buffer.from(PIXEL));
    expect(work.skipped).toEqual([]);
  });

  it("leaves out a link, whatever it points to", async () => {
    const workspace = await workspaceWith([]);
    await workspace.exec("ln", ["-s", "/etc/hostname", "geheim.txt"]);
    await workspace.exec("ln", ["-s", "/etc", "ordner"]);

    const work = await folderWork(workspace);

    expect(work.files).toEqual([]);
  });

  it("names what is too large to keep", async () => {
    const workspace = await workspaceWith([]);
    await workspace.handle.writeFiles([
      { path: at("film.bin"), content: new Uint8Array(MAX_FILE_BYTES + 1) },
      { path: at("notiz.txt"), content: "klein" },
    ]);

    const work = await folderWork(workspace);

    expect(work.files.map((file) => file.path)).toEqual(["notiz.txt"]);
    expect(work.skipped).toEqual(["film.bin"]);
  });

  it("keeps a limited number of files and names the others", async () => {
    const workspace = await workspaceWith([]);
    await workspace.handle.writeFiles(
      Array.from({ length: MAX_FILES + 3 }, (_, index) => ({
        path: at(`t/${String(index).padStart(4, "0")}.txt`),
        content: "x",
      })),
    );

    const work = await folderWork(workspace);

    expect(work.files).toHaveLength(MAX_FILES);
    expect(work.skipped).toEqual(["t/0200.txt", "t/0201.txt", "t/0202.txt"]);
  });
});

describe("what an agent changed in a clone", () => {
  async function changed() {
    const workspace = await workspaceWith(START);
    await workspace.handle.writeFiles([
      { path: at("src/one.txt"), content: "one\nTWO\nthree\n" },
      { path: at("src/neu.txt"), content: "ganz neu\n" },
      { path: at("bild.png"), content: PIXEL },
    ]);
    await workspace.exec("rm", ["old.txt"]);
    return workspace;
  }

  it("is one patch and its files, committed or not", async () => {
    const workspace = await changed();
    await workspace.exec("git", ["add", "src/neu.txt"]);
    await workspace.exec("git", [
      "-c",
      "user.email=a@b.c",
      "-c",
      "user.name=a",
      "commit",
      "-qm",
      "zwischendurch",
    ]);

    const work = await changedWork(workspace, { delivered: false });

    expect(work.files.map((file) => [file.role, file.path])).toEqual([
      ["changes", CHANGES_PATH],
      ["file", "bild.png"],
      ["file", "src/neu.txt"],
      ["file", "src/one.txt"],
    ]);
    const patch = work.files[0]!.content.toString("utf8");
    expect(patch).toContain("+TWO");
    expect(patch).toContain("deleted file mode");
    // Reading them changes nothing in the repository.
    const status = await workspace.exec("git", ["status", "--porcelain"]);
    expect(status.stdout).toContain(" D old.txt");
  });

  it("goes back into a fresh clone exactly as it was", async () => {
    const work = await changedWork(await changed(), { delivered: false });
    const fresh = await workspaceWith(START);

    const first = await restoreChanges(fresh, work.files[0]!.content);
    const second = await restoreChanges(fresh, work.files[0]!.content);

    expect(first).toEqual({ outcome: "applied" });
    expect(second).toEqual({ outcome: "applied" });
    expect(await fresh.handle.readFile(at("src/one.txt"))).toBe(
      "one\nTWO\nthree\n",
    );
    expect(await fresh.handle.readFile(at("src/neu.txt"))).toBe("ganz neu\n");
    expect(await fresh.handle.readBytes!(at("bild.png"))).toEqual(
      Buffer.from(PIXEL),
    );
    expect(await fresh.handle.readFile(at("old.txt"))).toBeNull();
    const staged = await fresh.exec("git", ["diff", "--cached", "--stat"]);
    expect(staged.stdout).toBe("");
  });

  it("keeps a colleague's later change and marks where both touched a line", async () => {
    const work = await changedWork(await changed(), { delivered: false });
    const later = await workspaceWith(START);
    await later.handle.writeFiles([
      { path: at("src/one.txt"), content: "one\nzwei\nthree\n" },
      { path: at("andere.txt"), content: "von jemand anderem\n" },
    ]);
    await later.exec("git", [
      "-c",
      "user.email=a@b.c",
      "-c",
      "user.name=a",
      "commit",
      "-qam",
      "später",
    ]);

    const restored = await restoreChanges(later, work.files[0]!.content);

    expect(restored).toEqual({ outcome: "conflicts", files: ["src/one.txt"] });
    const text = await later.handle.readFile(at("src/one.txt"));
    expect(text).toContain("zwei");
    expect(text).toContain("TWO");
    expect(text).toContain("<<<<<<<");
    expect(await later.handle.readFile(at("andere.txt"))).toBe(
      "von jemand anderem\n",
    );
  });

  it("says so and changes nothing when it no longer fits at all", async () => {
    const work = await changedWork(await changed(), { delivered: false });
    const other = await workspaceWith([
      { path: "src/one.txt", content: "völlig anders\n" },
    ]);

    const restored = await restoreChanges(other, work.files[0]!.content);

    expect(restored).toEqual({ outcome: "lost" });
    expect(await other.handle.readFile(at("src/one.txt"))).toBe(
      "völlig anders\n",
    );
    expect(await other.handle.readFile(at("src/neu.txt"))).toBeNull();
  });

  it("is nothing when only an install touched a lock file", async () => {
    const workspace = await workspaceWith(START);
    await workspace.handle.writeFiles([
      { path: at("package-lock.json"), content: '{ "lockfileVersion": 3 }\n' },
    ]);

    const work = await changedWork(workspace, { delivered: false });

    expect(work).toEqual({ files: [], skipped: [] });
  });

  it("is what came after the pull request, once one was opened", async () => {
    const workspace = await changed();
    await workspace.exec("git", ["add", "-A"]);
    await workspace.exec("git", [
      "-c",
      "user.email=a@b.c",
      "-c",
      "user.name=a",
      "commit",
      "-qm",
      "geliefert",
    ]);
    await workspace.handle.writeFiles([
      { path: at("danach.txt"), content: "noch nicht geliefert\n" },
    ]);

    const work = await changedWork(workspace, { delivered: true });

    expect(work.files.map((file) => file.path)).toEqual([
      CHANGES_PATH,
      "danach.txt",
    ]);
  });
});
