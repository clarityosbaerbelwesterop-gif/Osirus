import type { DiffLine } from "../ui/step-trace-view";

// What an agent changed in a repository, file by file, out of one patch: the
// patch kept with the agent, or the diff its run recorded.

export type ChangedFile = {
  path: string;
  state: "new" | "gone" | "moved" | "changed";
  added: number;
  removed: number;
  /** Its hunks; none for a picture or a file only known by its name. */
  lines: DiffLine[];
  /** Lines left out here because there are too many to show. */
  more: number;
};

/** A longer file is cut on the screen; the patch has all of it. */
const LINES_PER_FILE = 400;
/** Written by the run's record below the patch (coding/session.ts). */
const NEW_FILES = "\n# Untracked files\n";

const ESCAPES: Record<string, number> = { t: 9, n: 10, r: 13 };

/** Git puts a name with other letters in quotes and writes them as bytes. */
function plainName(name: string) {
  const quoted = /^"(.*)"$/.exec(name)?.[1];
  if (quoted === undefined) return name;
  const bytes: number[] = [];
  for (const [part, octal, char] of quoted.matchAll(
    /\\([0-7]{3})|\\(.)|[^\\]+/g,
  )) {
    if (octal) bytes.push(Number.parseInt(octal, 8));
    else if (char) bytes.push(ESCAPES[char] ?? char.charCodeAt(0));
    else bytes.push(...new TextEncoder().encode(part));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function pathOf(head: string) {
  const moved = /^rename to (.+)$/m.exec(head)?.[1];
  if (moved) return plainName(moved);
  // The new name; the old one for a deleted file; else, without a line of
  // text to show, both are in the first line and the same.
  const named =
    /^\+\+\+ ("?b\/.+)$/m.exec(head)?.[1] ??
    /^--- ("?a\/.+)$/m.exec(head)?.[1] ??
    /^diff --git (a\/(.+)) b\/\2$/m.exec(head)?.[1] ??
    /^diff --git ("a\/.+") "b\/.+"$/m.exec(head)?.[1];
  return named ? plainName(named.replace(/\t$/, "")).slice(2) : null;
}

function fileOf(section: string): ChangedFile | null {
  const start = section.search(/^(@@|GIT binary patch|Binary files )/m);
  const head = start < 0 ? section : section.slice(0, start);
  const path = pathOf(head);
  if (!path) return null;
  const body = section.slice(head.length);
  const lines = body.startsWith("@@") ? hunks(body) : [];
  const count = (kind: DiffLine["kind"]) =>
    lines.filter((line) => line.kind === kind).length;
  return {
    path,
    state: /^new file mode/m.test(head)
      ? "new"
      : /^deleted file mode/m.test(head)
        ? "gone"
        : /^rename from/m.test(head)
          ? "moved"
          : "changed",
    added: count("add"),
    removed: count("remove"),
    lines: lines.slice(0, LINES_PER_FILE),
    more: Math.max(0, lines.length - LINES_PER_FILE),
  };
}

/**
 * The lines of a file's hunks. Inside a hunk a line's first character says
 * what it is, so "--- x" there is a removed line and no header.
 */
function hunks(body: string): DiffLine[] {
  return body
    .replace(/\n$/, "")
    .split("\n")
    .map((text) =>
      text.startsWith("+")
        ? { kind: "add", text }
        : text.startsWith("-")
          ? { kind: "remove", text }
          : { kind: text.startsWith("@@") ? "hunk" : "context", text },
    );
}

export function changedFiles(diff: string): ChangedFile[] {
  const marker = diff.lastIndexOf(NEW_FILES);
  const patch = marker < 0 ? diff : diff.slice(0, marker);
  const files = patch
    .split(/^(?=diff --git )/m)
    .flatMap((section) => fileOf(section) ?? []);
  const names =
    marker < 0
      ? []
      : diff
          .slice(marker + NEW_FILES.length)
          .split("\n")
          .filter((line) => line.startsWith("+ "))
          .map((line) => line.slice(2).trim());
  return [
    ...files,
    ...names.map((path) => ({
      path,
      state: "new" as const,
      added: 0,
      removed: 0,
      lines: [],
      more: 0,
    })),
  ];
}
