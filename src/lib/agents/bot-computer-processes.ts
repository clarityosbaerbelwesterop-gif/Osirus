// What the Prozesse tab lists: Open Terminal's own executions, processes
// `ps` still sees on the awake machine, and commands written into the
// working folder so they survive the machine going to sleep.
//
// Chat commands run through the sandbox directly, not through Open
// Terminal's /execute. A tab that only asked /execute therefore said
// "Keine Prozesse." while the bot had just been working.

export type ListedProcess = {
  id: string;
  command: string;
  status: string;
  exit_code: number | null;
};

const SKIP_PS =
  /open_terminal|open-terminal|\bps\b|curl |runs\.jsonl|run-line\.json|step\.sh|sleep |tail -n 40/;

function asList(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  if (!body || typeof body !== "object") return [];
  const row = body as Record<string, unknown>;
  for (const key of ["executions", "processes", "items", "data", "results"]) {
    if (Array.isArray(row[key])) return row[key] as unknown[];
  }
  return [];
}

export function processesFromTerminal(body: unknown): ListedProcess[] {
  const out: ListedProcess[] = [];
  for (const item of asList(body)) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const command = typeof row.command === "string" ? row.command.trim() : "";
    if (!command) continue;
    const exit =
      typeof row.exit_code === "number"
        ? row.exit_code
        : typeof row.exitCode === "number"
          ? row.exitCode
          : null;
    const status = typeof row.status === "string" ? row.status : "exited";
    out.push({
      id: String(row.id ?? `term-${out.length}`).slice(0, 80),
      command: command.slice(0, 400),
      status,
      exit_code: exit,
    });
  }
  return out;
}

/** `ps -eo pid=,stat=,etime=,args=` — only tasks that are actually running. */
export function processesFromPs(stdout: string): ListedProcess[] {
  const out: ListedProcess[] = [];
  for (const line of stdout.split("\n")) {
    const match = line.trim().match(/^(\d+)\s+(\S+)\s+(\S+)\s+(.+)$/);
    if (!match) continue;
    const [, pid, stat, , args] = match;
    if (!/[RSD]/.test(stat ?? "")) continue;
    if (SKIP_PS.test(args ?? "")) continue;
    if ((args ?? "").startsWith("[")) continue;
    out.push({
      id: `pid-${pid}`,
      command: (args ?? "").slice(0, 400),
      status: "running",
      exit_code: null,
    });
  }
  return out;
}

export function processesFromJournal(text: string): ListedProcess[] {
  const out: ListedProcess[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as {
        id?: unknown;
        command?: unknown;
        status?: unknown;
        exit_code?: unknown;
      };
      if (typeof row.command !== "string" || !row.command.trim()) continue;
      out.push({
        id: String(row.id ?? `journal-${out.length}`).slice(0, 80),
        command: row.command.trim().slice(0, 400),
        status: row.status === "running" ? "running" : "exited",
        exit_code: typeof row.exit_code === "number" ? row.exit_code : null,
      });
    } catch {
      // a torn line is skipped
    }
  }
  return out.slice(-40);
}

export function mergeProcessLists(input: {
  terminal: unknown;
  ps: string;
  journal: string;
}): ListedProcess[] {
  const seen = new Set<string>();
  const out: ListedProcess[] = [];
  for (const item of [
    ...processesFromPs(input.ps),
    ...processesFromTerminal(input.terminal),
    ...processesFromJournal(input.journal),
  ]) {
    const key = item.command;
    if (seen.has(item.id) || seen.has(key)) continue;
    seen.add(item.id);
    seen.add(key);
    out.push(item);
  }
  return out.slice(0, 40);
}

export function exitCodeOf(body: unknown): number | null {
  if (!body || typeof body !== "object") return null;
  const row = body as { exit_code?: unknown; exitCode?: unknown };
  if (typeof row.exit_code === "number") return row.exit_code;
  if (typeof row.exitCode === "number") return row.exitCode;
  return null;
}
