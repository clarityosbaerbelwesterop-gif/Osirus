import { deliverable } from "../coding/deliver-run";
import { REPO_DIR, START_REF, type CodingWorkspace } from "../coding/workspace";
import { isSafeRelativePath, type SandboxHandle } from "../sandbox/driver";

// What a cloud agent's work looks like on its computer, and back again.
//
// The computer is deleted with its run (lib/coding/release.ts). Without a
// repository everything in the folder is the work. In a clone the work is
// what differs from the commit it started from: one patch, new files
// included, to begin the next run with, and the changed files one by one for
// the person. Nothing here decides who may have it; run-work.ts stores it.

export const MAX_FILE_BYTES = 2_000_000;
export const MAX_FILES = 200;
/** All of one run's files together. */
export const MAX_RUN_BYTES = 10_000_000;
export const MAX_CHANGES_BYTES = 3_000_000;
export const CHANGES_PATH = "aenderungen.patch";

export type WorkFile = {
  role: "file" | "changes";
  path: string;
  content: Buffer;
};
export type Work = {
  files: WorkFile[];
  /** Left out: too large, or more than are kept. */
  skipped: string[];
};

// Next to the repository, never in it: they show up in no diff.
const PATCH = ".osirus-keep.patch";
const KEPT = ".osirus-kept.patch";
const KEPT_STATE = ".osirus-kept.state";

/** What programs put into a folder on their own. */
const NOISE = [
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  "*.pyc",
  ".pytest_cache",
  ".mypy_cache",
  ".cache",
  ".npm",
  ".next",
  ".DS_Store",
];

// Names come one per line: "kind|bytes|path". A name git has to quote (a line
// break in it) is not found by stat and left out.
const SIZES = `tr '\\n' '\\0' | LC_ALL=C xargs -0 -r stat -c '%F|%s|%n' -- 2>/dev/null || true`;
const GIT = "git -c core.quotePath=false --no-optional-locks";

function shell(workspace: CodingWorkspace, script: string) {
  return workspace.handle.runCommand({
    cmd: "sh",
    args: ["-c", script],
    cwd: REPO_DIR,
    timeoutMs: 90_000,
  });
}

function sizes(stdout: string) {
  const seen = new Map<string, number>();
  for (const line of stdout.split("\n")) {
    // A link is left out: it can lead out of the folder.
    const match = /^regular (?:empty )?file\|(\d+)\|(.+)$/.exec(line);
    if (match) seen.set(match[2]!, Number(match[1]));
  }
  return seen;
}

async function bytesOf(handle: SandboxHandle, path: string) {
  if (handle.readBytes) {
    const bytes = await handle.readBytes(path);
    return bytes ? Buffer.from(bytes) : null;
  }
  const result = await handle.runCommand({
    cmd: "base64",
    args: ["-w0", path],
    timeoutMs: 30_000,
  });
  return result.exitCode === 0 ? Buffer.from(result.stdout, "base64") : null;
}

/** Read these files, within the limits; the rest is named. */
async function readFiles(
  workspace: CodingWorkspace,
  found: Map<string, number>,
): Promise<Work> {
  const wanted: string[] = [];
  const skipped: string[] = [];
  let total = 0;
  for (const [path, bytes] of [...found].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (
      !isSafeRelativePath(path) ||
      bytes > MAX_FILE_BYTES ||
      wanted.length >= MAX_FILES ||
      total + bytes > MAX_RUN_BYTES
    ) {
      skipped.push(path);
      continue;
    }
    total += bytes;
    wanted.push(path);
  }
  const files: WorkFile[] = [];
  for (let from = 0; from < wanted.length; from += 8) {
    const read = await Promise.all(
      wanted.slice(from, from + 8).map(async (path) => ({
        path,
        content: await bytesOf(workspace.handle, `${REPO_DIR}/${path}`),
      })),
    );
    for (const { path, content } of read) {
      if (content && content.length <= MAX_FILE_BYTES)
        files.push({ role: "file", path, content });
      else skipped.push(path);
    }
  }
  return { files, skipped };
}

/** Everything in the folder of a computer without a repository. */
export async function folderWork(workspace: CodingWorkspace): Promise<Work> {
  const listed = await shell(
    workspace,
    `${GIT} ls-files --cached --others --exclude-standard ${NOISE.map(
      (name) => `--exclude='${name}'`,
    ).join(" ")} | ${SIZES}`,
  );
  if (listed.exitCode !== 0) throw new Error("work_not_listed");
  return readFiles(workspace, sizes(listed.stdout));
}

/**
 * What a clone changed and did not deliver. `delivered` names the last
 * commit as the start: what a pull request holds is not work left behind.
 */
export async function changedWork(
  workspace: CodingWorkspace,
  { delivered }: { delivered: boolean },
): Promise<Work> {
  const from = delivered ? "HEAD" : START_REF;
  // The changes are read from an index of its own, as CodingWorkspace.filesId
  // does: the repository's own index stays as the agent left it.
  const made = await shell(
    workspace,
    [
      `cp -p "$(git rev-parse --git-path index)" ../.osirus-keep-index 2>/dev/null`,
      "export GIT_INDEX_FILE=../.osirus-keep-index",
      "git add -A || exit 1",
      `git diff --cached --binary --full-index --no-color --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/ ${from} -- > ../${PATCH} || exit 1`,
      `echo ../${PATCH} | ${SIZES}`,
      `git -c core.quotePath=false diff --cached --name-only --no-renames --diff-filter=ACMT ${from} -- | ${SIZES}`,
    ].join("\n"),
  );
  if (made.exitCode !== 0) throw new Error("work_not_listed");
  const found = sizes(made.stdout);
  const bytes = found.get(`../${PATCH}`) ?? 0;
  found.delete(`../${PATCH}`);
  if (!bytes) return { files: [], skipped: [] };
  if (bytes > MAX_CHANGES_BYTES) {
    const work = await readFiles(workspace, found);
    return { files: work.files, skipped: [CHANGES_PATH, ...work.skipped] };
  }
  const patch = await bytesOf(workspace.handle, PATCH);
  if (!patch) throw new Error("work_not_read");
  // A lock file an install touched on its own is no work.
  if (!deliverable(patch.toString("utf8"), 0))
    return { files: [], skipped: [] };
  const work = await readFiles(workspace, found);
  return {
    files: [
      { role: "changes", path: CHANGES_PATH, content: patch },
      ...work.files,
    ],
    skipped: work.skipped,
  };
}

export type Restored =
  | { outcome: "applied" }
  /** Applied, with conflict markers in these files. */
  | { outcome: "conflicts"; files: string[] }
  /** They no longer fit the repository; nothing was changed. */
  | { outcome: "lost" };

/**
 * Put the changes of an earlier run back into a fresh clone, once: asked
 * again (the stage was cut and repeated), it only says how it went.
 */
export async function restoreChanges(
  workspace: CodingWorkspace,
  patch: Uint8Array,
): Promise<Restored> {
  await workspace.handle.writeFiles([{ path: KEPT, content: patch }]);
  const result = await shell(
    workspace,
    [
      `state=../${KEPT_STATE}`,
      `if [ ! -f "$state" ]; then`,
      `  if git apply --3way --whitespace=nowarn ../${KEPT} >/dev/null 2>&1; then echo applied > "$state.new"`,
      `  elif [ -n "$(git ls-files --unmerged)" ]; then`,
      `    { echo conflicts; ${GIT} diff --name-only --diff-filter=U; } > "$state.new"`,
      `  else echo lost > "$state.new"; fi`,
      // Unstaged, as if the agent had just made them.
      "  git reset -q",
      `  mv "$state.new" "$state"`,
      "fi",
      `cat "$state"`,
    ].join("\n"),
  );
  const [outcome, ...files] = result.stdout.split("\n").filter(Boolean);
  if (outcome === "applied") return { outcome };
  if (outcome === "conflicts")
    return { outcome, files: [...new Set(files)].slice(0, 40) };
  if (outcome === "lost") return { outcome };
  throw new Error("work_not_restored");
}
