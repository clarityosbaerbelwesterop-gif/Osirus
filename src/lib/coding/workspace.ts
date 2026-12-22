import { createHash } from "node:crypto";
import {
  canonicalGithubCloneUrl,
  cloneBranch,
  cloneDepth,
} from "./clone-target";
import {
  isSafeRelativePath,
  type CommandResult,
  type SandboxHandle,
} from "../sandbox/driver";
import { Workbench } from "./workbench";

// A repository the agent works in.
//
// Everything goes through the sandbox handle, so the same code drives Vercel
// Sandbox in production and the temporary-directory adapter in tests and CI.
// Paths are checked twice: syntactically here, and against the real
// filesystem inside the sandbox with realpath, so a symlink planted in a
// repository cannot turn a write under src/ into a write anywhere else.

export const REPO_DIR = "repo";

const SECRET_ENV_NAMES = ["GIT_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"];

export type CommandRecord = CommandResult & { cwd: string; at: string };

/**
 * Dependency installs run in the background (they took 60-90 s and held the
 * whole answer back). Markers live next to the repository, never in it, so
 * they show up in no diff.
 */
const INSTALL_DIR = "../.osirus-install";
const INSTALL_TIMEOUT_S = 600;
/** Commands that read the tree and never need installed dependencies. */
const NEEDS_NO_INSTALL = new Set([
  "git",
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
  "find",
  "pwd",
  "realpath",
  "stat",
  "test",
  "echo",
]);

/** The largest file the agent edits. A larger one is refused, never cut. */
const MAX_EDIT_BYTES = 2_000_000;
/** How far into a file the pages of a read go. */
const MAX_READ_BYTES = 10_000_000;
/** What one read hands the agent when it does not ask for more. */
const PAGE_CHARS = 20_000;
/**
 * The commit the run started from. The changes of a run are what differs
 * from it, committed or not: against the last commit alone, a run's work
 * was gone from its diff the moment it was committed.
 */
export const START_REF = "refs/osirus/start";
/** Paths a file list returns. */
const MAX_PATHS = 800;
/** Longer than any credential `redact` knows by its form. */
const CREDENTIAL_CHARS = 300;
/** Matches a search returns, and the length of each: a minified line is cut. */
const MAX_MATCHES = 200;
const MATCH_CHARS = 400;
/** The patch kept for the page and the checks, from its start. */
export const MAX_PATCH_CHARS = 100_000;

/** Part of a file, in whole lines. */
export type FilePage = {
  content: string;
  fromLine: number;
  toLine: number;
  totalLines: number;
  /** Where the next page starts; null when this one reaches the end. */
  nextLine: number | null;
  /** The page is one line that is longer than a page, without its end. */
  cut: boolean;
};

/** POSIX single-quote a word for sh -c. */
export function shellQuote(word: string) {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

/**
 * Long commands outlive the request that starts them: a slice ends at 240 s
 * and the platform ends the function at 300 s, while a large repository's
 * tests or build take longer. A command the agent runs, and each of the
 * repository's checks, therefore runs as a job in the workspace: started in
 * the background, its exit code and the tail of its output kept in files
 * next to the repository (never in it, so they show up in no diff). When a
 * slice ends while the job runs, the job goes on; the next slice that asks
 * for the same command under the same key waits for that job instead of
 * starting it again, and a finished job's result is reused under that key.
 */
const JOBS_DIR = "../.osirus-jobs";
/** Output kept per stream, enough for the record and the failure analysis. */
const JOB_OUTPUT_BYTES = 20_000;
/** Jobs untouched for longer than this are pruned when a new one starts. */
const JOB_RETENTION_MIN = 240;
/** The machine's boot, so a job lost with a restarted VM is told apart. */
const BOOT_ID =
  "$(cat /proc/sys/kernel/random/boot_id 2>/dev/null || echo none)";

type JobState =
  | { kind: "missing" | "lost" | "running" }
  | {
      kind: "done";
      exitCode: number | null;
      startedAt: number;
      endedAt: number;
      /** What it printed, where that came with its end. */
      out?: string;
      err?: string;
    };

/** A folder of the workspace as the repository sees it. */
function within(cwd: string) {
  return cwd === REPO_DIR ? "." : cwd.slice(REPO_DIR.length + 1);
}

/** A repository-relative path as it is used. Refuses what leads elsewhere. */
function relativePath(path: string) {
  const relative = path.replace(/^\.\/+/, "") || ".";
  if (relative !== "." && !isSafeRelativePath(relative))
    throw new Error("path_outside_repository");
  return relative;
}

/** The error a command cut by its signal ends with: the reason, not a code. */
export function abortedBy(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  return new Error(typeof reason === "string" ? reason : "aborted");
}

export class CodingWorkspace {
  /** Every command run, in order: the Terminal tab and the evidence for tests. */
  readonly log: CommandRecord[] = [];
  private rootAbsolute: Promise<string> | null = null;
  /** True once no background install can still be running. */
  private installSettled = false;
  /** Does the file work in one call each, where it can run. */
  readonly bench: Workbench;

  constructor(
    readonly handle: SandboxHandle,
    private readonly secrets: string[] = [],
  ) {
    this.bench = new Workbench(handle, REPO_DIR);
  }

  get id() {
    return this.handle.sandboxId;
  }

  /** Register a credential so every later record redacts it. */
  addSecret(secret: string) {
    if (secret.length >= 8 && !this.secrets.includes(secret))
      this.secrets.push(secret);
  }

  /** Redact anything that looks like, or is, a credential from command output. */
  redact(text: string) {
    let out = text;
    for (const secret of this.secrets)
      if (secret.length >= 8) out = out.split(secret).join("[REDACTED]");
    return out
      .replace(
        /(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,
        "[REDACTED]",
      )
      .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/g, "$1[REDACTED]@");
  }

  async exec(
    cmd: string,
    args: string[] = [],
    options: {
      cwd?: string;
      timeoutMs?: number;
      env?: Record<string, string>;
      signal?: AbortSignal;
      record?: boolean;
    } = {},
  ): Promise<CommandRecord> {
    const cwd = options.cwd ?? REPO_DIR;
    if (!isSafeRelativePath(cwd)) throw new Error("cwd_outside_workspace");
    if (!NEEDS_NO_INSTALL.has(cmd)) await this.awaitInstall(options.signal);
    const result = await this.handle.runCommand({
      cmd,
      args,
      cwd,
      env: options.env,
      timeoutMs: options.timeoutMs ?? 180_000,
      signal: options.signal,
    });
    // Cut by its signal (a slice deadline, a pause, a stop): the command did
    // not fail, it did not finish. Reported as such, never as an exit code.
    if (options.signal?.aborted && result.exitCode === null)
      throw abortedBy(options.signal);
    const record: CommandRecord = {
      ...result,
      command: this.redact(result.command),
      stdout: this.redact(result.stdout).slice(-20_000),
      stderr: this.redact(result.stderr).slice(-20_000),
      cwd,
      at: new Date().toISOString(),
    };
    if (options.record !== false) this.log.push(record);
    return record;
  }

  /**
   * Run a command as a job that outlives the slice (see JOBS_DIR). `key`
   * names what the result belongs to -- the stage, and the state of the work
   * -- so a finished job is reused only where nothing it depends on changed.
   * Without a driver that keeps a process running between calls, the command
   * runs inline, as exec does.
   */
  async runJob(
    cmd: string,
    args: string[],
    options: {
      key: string;
      cwd?: string;
      timeoutMs?: number;
      signal?: AbortSignal;
    },
  ): Promise<CommandRecord> {
    const { signal } = options;
    // Commands that only read the tree are quick: a job's extra round trips
    // would cost more than they could save.
    if (!this.handle.startBackground || NEEDS_NO_INSTALL.has(cmd))
      return this.exec(cmd, args, {
        cwd: options.cwd,
        timeoutMs: options.timeoutMs,
        signal,
      });
    const cwd = options.cwd ?? REPO_DIR;
    if (
      !isSafeRelativePath(cwd) ||
      (cwd !== REPO_DIR && !cwd.startsWith(`${REPO_DIR}/`))
    )
      throw new Error("cwd_outside_workspace");
    if (!NEEDS_NO_INSTALL.has(cmd)) await this.awaitInstall(signal);
    const id = createHash("sha256")
      .update(JSON.stringify([options.key, cmd, args, cwd]))
      .digest("hex")
      .slice(0, 24);
    const dir = `${JOBS_DIR}/${id}`;
    const timeoutS = Math.max(
      1,
      Math.ceil((options.timeoutMs ?? 180_000) / 1000),
    );
    const waitedFrom = Date.now();
    let state = await this.benchJob(dir, cmd, args, cwd, timeoutS, signal);
    if (state.kind === "lost") {
      // Started by an earlier slice, finished since, or not there at all.
      state = await this.jobState(dir, 0, signal);
      // A job lost with its machine is started once more, never in a loop.
      for (let round = 0; state.kind !== "done" && round < 3; round += 1) {
        if (state.kind !== "running")
          await this.startJob(dir, cmd, args, cwd, timeoutS);
        state = await this.jobState(dir, timeoutS + 60, signal);
      }
    }
    const command = this.redact([cmd, ...args].join(" "));
    if (state.kind !== "done") {
      const record: CommandRecord = {
        command,
        exitCode: null,
        stdout: "",
        stderr: `job_${state.kind}: the command did not finish in the workspace`,
        durationMs: Date.now() - waitedFrom,
        cwd,
        at: new Date().toISOString(),
      };
      this.log.push(record);
      return record;
    }
    const read = async (stream: "out" | "err", known?: string) =>
      known ??
      this.handle
        .runCommand({
          cmd: "cat",
          args: [`${dir}/${stream}`],
          cwd: REPO_DIR,
          timeoutMs: 15_000,
        })
        .then((result) => (result.exitCode === 0 ? result.stdout : ""));
    const [stdout, stderr] = await Promise.all([
      read("out", state.out),
      read("err", state.err),
    ]);
    const ran = state.endedAt - state.startedAt;
    const record: CommandRecord = {
      command,
      exitCode: state.exitCode,
      stdout: this.redact(stdout).slice(-JOB_OUTPUT_BYTES),
      stderr:
        this.redact(stderr).slice(-JOB_OUTPUT_BYTES) +
        // timeout(1) ends a command that ran past its limit with 124.
        (state.exitCode === 124 ? `\n[stopped after ${timeoutS} s]` : ""),
      durationMs:
        Number.isFinite(ran) && ran >= 0 ? ran : Date.now() - waitedFrom,
      cwd,
      at: new Date().toISOString(),
    };
    this.log.push(record);
    return record;
  }

  /**
   * The job through the workbench: started and waited for at the same
   * moment, and its output comes with its end. "lost" where that did not
   * work out; the commands below then look at the same files.
   */
  private async benchJob(
    dir: string,
    cmd: string,
    args: string[],
    cwd: string,
    timeoutS: number,
    signal?: AbortSignal,
  ): Promise<JobState> {
    try {
      const state = await this.bench.job(
        {
          dir,
          cmd,
          args,
          cwd: within(cwd),
          timeoutS,
          outputBytes: JOB_OUTPUT_BYTES,
          retentionMin: JOB_RETENTION_MIN,
        },
        (timeoutS + 60) * 1000,
        signal,
      );
      if (signal?.aborted) throw abortedBy(signal);
      if (state?.kind !== "done") return state ?? { kind: "lost" };
      return {
        kind: "done",
        exitCode: state.exitCode,
        startedAt: state.startedAt ?? Number.NaN,
        endedAt: state.endedAt ?? Number.NaN,
        out: state.stdout,
        err: state.stderr,
      };
    } catch (error) {
      if (signal?.aborted) throw abortedBy(signal);
      throw error;
    }
  }

  /** Prepare a job's directory, then start it in the background. */
  private async startJob(
    dir: string,
    cmd: string,
    args: string[],
    cwd: string,
    timeoutS: number,
  ) {
    const d = shellQuote(dir);
    const command = [cmd, ...args].map(shellQuote).join(" ");
    // The markers exist before the process does, so a wait that starts a
    // moment later can never take a starting job for a missing one.
    await this.handle.runCommand({
      cmd: "sh",
      args: [
        "-c",
        `D=${d}; mkdir -p "$D" && rm -f "$D/exit" "$D/pid" "$D/out" "$D/err" && ` +
          `echo ${BOOT_ID} > "$D/boot" && date +%s > "$D/t0" && date +%s%3N > "$D/started"; ` +
          `find ${shellQuote(JOBS_DIR)} -mindepth 1 -maxdepth 1 -type d -mmin +${JOB_RETENTION_MIN} -exec rm -rf {} + 2>/dev/null; true`,
      ],
      cwd: REPO_DIR,
      timeoutMs: 15_000,
    });
    await this.handle.startBackground!({
      cmd: "sh",
      args: [
        "-c",
        `D=${d}; echo $$ > "$D/pid"; ` +
          `(cd ${shellQuote(within(cwd))} && exec timeout -k 10 ${timeoutS} ${command}) > "$D/out.full" 2> "$D/err.full" < /dev/null; code=$?; ` +
          `tail -c ${JOB_OUTPUT_BYTES} "$D/out.full" > "$D/out"; tail -c ${JOB_OUTPUT_BYTES} "$D/err.full" > "$D/err"; ` +
          `rm -f "$D/out.full" "$D/err.full"; date +%s%3N > "$D/ended"; echo $code > "$D/exit.tmp" && mv "$D/exit.tmp" "$D/exit"`,
      ],
      cwd: REPO_DIR,
    });
  }

  /**
   * Where a job stands, waiting up to `waitS` seconds for it to finish. The
   * signal ends the wait, never the job: that is the point of a job.
   */
  private async jobState(
    dir: string,
    waitS: number,
    signal?: AbortSignal,
  ): Promise<JobState> {
    const result = await this.handle
      .runCommand({
        cmd: "sh",
        args: [
          "-c",
          `D=${shellQuote(dir)}; B=${BOOT_ID}; i=0; while :; do ` +
            `if [ -f "$D/exit" ]; then echo "done $(cat "$D/exit") $(cat "$D/started" 2>/dev/null || echo x) $(cat "$D/ended" 2>/dev/null || echo x)"; exit 0; fi; ` +
            `if [ ! -f "$D/started" ]; then echo missing; exit 0; fi; ` +
            `if [ "$(cat "$D/boot" 2>/dev/null)" != "$B" ]; then echo lost; exit 0; fi; ` +
            // Started but never ran, or died without writing its exit code.
            `if [ ! -f "$D/pid" ] && [ $(( $(date +%s) - $(cat "$D/t0" 2>/dev/null || echo 0) )) -gt 30 ]; then echo lost; exit 0; fi; ` +
            `if [ -f "$D/pid" ] && ! kill -0 "$(cat "$D/pid")" 2>/dev/null && [ ! -f "$D/exit" ]; then echo lost; exit 0; fi; ` +
            `if [ "$i" -ge ${Math.max(0, Math.floor(waitS))} ]; then echo running; exit 0; fi; ` +
            `sleep 1; i=$((i+1)); done`,
        ],
        cwd: REPO_DIR,
        timeoutMs: (waitS + 30) * 1000,
        signal,
      })
      .catch((error: unknown) => {
        if (signal?.aborted) throw abortedBy(signal);
        throw error;
      });
    if (signal?.aborted) throw abortedBy(signal);
    const [kind, exit, started, ended] = result.stdout.trim().split(/\s+/);
    if (kind === "done") {
      const exitCode = Number.parseInt(exit ?? "", 10);
      return {
        kind: "done",
        exitCode: Number.isFinite(exitCode) ? exitCode : null,
        startedAt: Number(started),
        endedAt: Number(ended),
      };
    }
    if (kind === "missing" || kind === "running") return { kind };
    return { kind: "lost" };
  }

  /**
   * Start the dependency install without waiting for it. Returns false when
   * the driver cannot run a background process; the caller installs inline.
   */
  async startInstall(cmd: string, args: string[]) {
    if (!this.handle.startBackground) return false;
    const command = [cmd, ...args].map(shellQuote).join(" ");
    // The marker is set before the background process starts, so a command
    // issued a moment later can never miss a running install.
    await this.handle.runCommand({
      cmd: "sh",
      args: [
        "-c",
        `mkdir -p ${INSTALL_DIR} && rm -f ${INSTALL_DIR}/exit ${INSTALL_DIR}/log && touch ${INSTALL_DIR}/started`,
      ],
      cwd: REPO_DIR,
      timeoutMs: 15_000,
    });
    await this.handle.startBackground({
      cmd: "sh",
      args: [
        "-c",
        `timeout ${INSTALL_TIMEOUT_S} ${command} > ${INSTALL_DIR}/log 2>&1; echo $? > ${INSTALL_DIR}/exit`,
      ],
      cwd: REPO_DIR,
    });
    this.installSettled = false;
    return true;
  }

  /**
   * Wait for a background install before a command that may need its
   * dependencies. One check per workspace object; the install's own output
   * lands in the log like any other command.
   */
  async awaitInstall(signal?: AbortSignal) {
    if (this.installSettled) return;
    const started = Date.now();
    const result = await this.handle.runCommand({
      cmd: "sh",
      args: [
        "-c",
        `[ -f ${INSTALL_DIR}/started ] || { echo none; exit 0; }; ` +
          `i=0; while [ ! -f ${INSTALL_DIR}/exit ] && [ $i -lt ${INSTALL_TIMEOUT_S + 30} ]; do sleep 1; i=$((i+1)); done; ` +
          `echo "exit=$(cat ${INSTALL_DIR}/exit 2>/dev/null || echo timeout)"; tail -c 4000 ${INSTALL_DIR}/log 2>/dev/null; ` +
          // Reported once: a reattached workspace does not log it again.
          `[ -f ${INSTALL_DIR}/exit ] && rm -f ${INSTALL_DIR}/started; true`,
      ],
      cwd: REPO_DIR,
      timeoutMs: (INSTALL_TIMEOUT_S + 60) * 1000,
      signal,
    });
    this.installSettled = true;
    const output = result.stdout ?? "";
    if (result.exitCode !== 0 || output.startsWith("none")) return;
    const exit = /^exit=(\d+)/.exec(output)?.[1];
    this.log.push({
      command: "dependency install (background)",
      exitCode: exit === undefined ? null : Number(exit),
      stdout: this.redact(output.replace(/^exit=\S+\n?/, "")).slice(-20_000),
      stderr: "",
      durationMs: Date.now() - started,
      cwd: REPO_DIR,
      at: new Date().toISOString(),
    } as CommandRecord);
  }

  /** The repository's absolute path, asked for once. */
  private root() {
    this.rootAbsolute ??= this.handle
      .runCommand({ cmd: "pwd", args: [], cwd: REPO_DIR, timeoutMs: 10_000 })
      .then((result) => {
        const root = result.stdout.trim();
        if (result.exitCode !== 0 || !root.startsWith("/"))
          throw new Error("workspace_root_unavailable");
        return root;
      })
      .catch((error: unknown) => {
        this.rootAbsolute = null;
        throw error;
      });
    return this.rootAbsolute;
  }

  /** Resolve a repository-relative path, refusing traversal and symlink escape. */
  async resolve(path: string) {
    const relative = relativePath(path);
    const root = await this.root();
    const result = await this.handle.runCommand({
      cmd: "realpath",
      args: ["-m", "--", relative],
      cwd: REPO_DIR,
      timeoutMs: 10_000,
    });
    const real = result.stdout.trim();
    if (
      result.exitCode !== 0 ||
      (real !== root && !real.startsWith(`${root}/`))
    ) {
      throw new Error("path_escapes_repository");
    }
    // A symlink into .git resolves inside the root, so check the real path too.
    if (real !== root && !isSafeRelativePath(real.slice(root.length + 1)))
      throw new Error("path_outside_repository");
    return relative;
  }

  /**
   * All a command printed that only reads the repository. `exec` keeps the
   * end of an output, as a log should. Taken for content, that lost the
   * start of every file, file list and diff over 20,000 characters.
   */
  private whole(cmd: "find" | "git" | "grep" | "head", args: string[]) {
    return this.handle.runCommand({
      cmd,
      args,
      cwd: REPO_DIR,
      timeoutMs: 180_000,
    });
  }

  async read(path: string, maxBytes = 200_000) {
    const found = await this.bench.one({
      op: "read",
      path: relativePath(path),
      maxBytes,
    });
    if (found) return this.redact(found.content);
    const relative = await this.resolve(path);
    const result = await this.whole("head", [
      "-c",
      String(maxBytes),
      "--",
      relative,
    ]);
    if (result.exitCode !== 0)
      throw new Error(
        `read_failed:${this.redact(result.stderr).slice(0, 120)}`,
      );
    if (result.stdout.includes("\u0000")) throw new Error("binary_file");
    return this.redact(result.stdout);
  }

  /** Several files at once. One that cannot be read is left out. */
  async readMany(paths: string[], maxBytes: number) {
    const contents: Record<string, string> = {};
    const parts = Array.from({ length: Math.ceil(paths.length / 40) }, (_, n) =>
      paths.slice(n * 40, (n + 1) * 40),
    );
    const read = await Promise.all(
      parts.map((part) =>
        this.bench.run<"read">(
          part.map((path) => ({
            op: "read",
            path: relativePath(path),
            maxBytes,
          })),
        ),
      ),
    );
    const left = parts.flatMap((part, n) => {
      const answers = read[n];
      if (!answers) return part;
      part.forEach((path, index) => {
        const answer = answers[index]!;
        if ("ok" in answer) contents[path] = this.redact(answer.ok.content);
      });
      return [];
    });
    // Without the workbench each read is two calls: ten files at a time.
    const waiting = left.values();
    const reader = async () => {
      for (const path of waiting) {
        const content = await this.read(path, maxBytes).catch(() => null);
        if (content !== null) contents[path] = content;
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(10, left.length) }, reader),
    );
    return contents;
  }

  /** A file in pages of whole lines, for a reader with limited room. */
  async readPage(
    path: string,
    { fromLine = 1, maxChars = PAGE_CHARS } = {},
  ): Promise<FilePage> {
    const page = await this.bench.one({
      op: "page",
      path: relativePath(path),
      fromLine,
      maxChars,
      maxBytes: MAX_READ_BYTES,
    });
    // A line that was cut may end within a credential, which is then not
    // recognised: that one is read below, redacted before it is cut.
    if (page && !page.cut)
      return { ...page, content: this.redact(page.content) };
    // Each line keeps its newline: the pages add up to the file.
    const lines = (await this.read(path, MAX_READ_BYTES)).split(/(?<=\n)/);
    const start = Math.min(Math.max(fromLine, 1), lines.length) - 1;
    let end = start;
    let size = 0;
    while (end < lines.length) {
      size += lines[end]!.length;
      if (size > maxChars && end > start) break;
      end += 1;
    }
    const content = lines.slice(start, end).join("");
    return {
      content: content.slice(0, maxChars),
      fromLine: start + 1,
      toLine: end,
      totalLines: lines.length,
      nextLine: end < lines.length ? end + 1 : null,
      cut: content.length > maxChars,
    };
  }

  /**
   * The exact text of a file that is about to be written back: the whole
   * file, nothing redacted, and refused where it is not text.
   */
  private async exact(relative: string) {
    const target = `${REPO_DIR}/${relative}`;
    const bytes = this.handle.readBytes
      ? await this.handle.readBytes(target)
      : await this.handle
          .readFile(target)
          .then((text) => (text === null ? null : Buffer.from(text, "utf8")));
    if (!bytes) throw new Error("read_failed:no such file");
    if (bytes.length > MAX_EDIT_BYTES)
      throw new Error("file_too_large_to_edit");
    if (bytes.includes(0)) throw new Error("binary_file");
    try {
      // `ignoreBOM` keeps a byte order mark where it is.
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        bytes,
      );
    } catch {
      throw new Error("binary_file");
    }
  }

  async write(path: string, content: string) {
    if (
      await this.bench.one({ op: "write", path: relativePath(path), content })
    )
      return;
    const relative = await this.resolve(path);
    // A symlink at the target itself is refused outright: writing through it
    // is exactly the escape the realpath check exists to stop.
    const link = await this.exec("test", ["-L", relative], { record: false });
    if (link.exitCode === 0)
      throw new Error("refusing_to_write_through_symlink");
    await this.handle.writeFiles([
      { path: `${REPO_DIR}/${relative}`, content },
    ]);
  }

  /** Exact search-and-replace. Fails unless the search text occurs exactly once. */
  async replace(path: string, search: string, replacement: string) {
    const done = await this.bench.one({
      op: "replace",
      path: relativePath(path),
      search,
      replacement,
      maxBytes: MAX_EDIT_BYTES,
    });
    if (done) return { path, ...done };
    const content = await this.exact(await this.resolve(path));
    const first = content.indexOf(search);
    if (first < 0) throw new Error("search_text_not_found");
    if (content.indexOf(search, first + search.length) >= 0)
      throw new Error("search_text_not_unique");
    await this.write(
      path,
      content.slice(0, first) +
        replacement +
        content.slice(first + search.length),
    );
    // The line the change starts on: the step's diff names it.
    return {
      path,
      replacedAt: first,
      line: content.slice(0, first).split("\n").length,
    };
  }

  async remove(path: string) {
    const relative = await this.resolve(path);
    const result = await this.exec("rm", ["-f", "--", relative]);
    if (result.exitCode !== 0) throw new Error("delete_failed");
  }

  async rename(from: string, to: string) {
    const source = await this.resolve(from);
    const target = await this.resolve(to);
    const result = await this.exec("mv", ["--", source, target]);
    if (result.exitCode !== 0) throw new Error("rename_failed");
  }

  async tree(path = ".", depth = 3, { filesOnly = false } = {}) {
    const levels = Math.min(Math.max(depth, 1), 8);
    const found = await this.bench.one({
      op: "tree",
      path: relativePath(path),
      depth: levels,
      filesOnly,
      limit: MAX_PATHS,
    });
    if (found) return found.paths.map((line) => this.redact(line));
    const relative = await this.resolve(path);
    const result = await this.whole("find", [
      relative,
      "-maxdepth",
      String(levels),
      ...(filesOnly ? ["-type", "f"] : []),
      "-not",
      "-path",
      "*/.git/*",
      "-not",
      "-path",
      "*/node_modules/*",
      "-not",
      "-name",
      ".git",
    ]);
    return this.redact(result.stdout)
      .split("\n")
      .map((line) => line.replace(/^\.\//, ""))
      .filter((line) => line && line !== ".")
      .sort()
      .slice(0, MAX_PATHS);
  }

  async search(pattern: string, path = ".") {
    // Longer than shown, so that a credential is whole when it is redacted.
    const found = await this.bench.one({
      op: "search",
      text: pattern,
      path: relativePath(path),
      perFile: 20,
      limit: MAX_MATCHES,
      lineChars: MATCH_CHARS + CREDENTIAL_CHARS,
    });
    if (found)
      return found.matches.map((line) =>
        this.redact(line).slice(0, MATCH_CHARS),
      );
    const relative = await this.resolve(path);
    // Fixed-string search: the pattern is never interpreted as a regex, so a
    // model-written pattern cannot become a catastrophic backtracking case.
    const result = await this.whole("grep", [
      "-rnIF",
      "--exclude-dir=.git",
      "--exclude-dir=node_modules",
      "-m",
      "20",
      "--",
      pattern,
      relative,
    ]);
    return this.redact(result.stdout)
      .split("\n")
      .filter(Boolean)
      .slice(0, MAX_MATCHES)
      .map((line) => line.replace(/^\.\//, "").slice(0, MATCH_CHARS));
  }

  async gitStatus() {
    return this.redact(
      (await this.whole("git", ["status", "--porcelain=v1"])).stdout,
    );
  }

  /** Remember where the run starts. */
  async markStart() {
    await this.exec("git", ["update-ref", START_REF, "HEAD"], {
      record: false,
    });
  }

  /** Commits made since the run started. */
  async commitsSinceStart() {
    const result = await this.exec(
      "git",
      ["rev-list", "--count", `${START_REF}..HEAD`],
      { record: false },
    );
    // A workspace opened before the start was remembered has none.
    return result.exitCode === 0 ? Number(result.stdout.trim()) || 0 : 0;
  }

  /**
   * A name for the content of all files git keeps or would keep: the same
   * files have the same name, whatever was committed in between. Null where
   * git cannot tell. Read through an index of its own, so what the agent
   * staged stays as it is.
   */
  async filesId() {
    const index = "../.osirus-index";
    const result = await this.exec(
      "sh",
      [
        "-c",
        `cp -p "$(git rev-parse --git-path index)" ${index} 2>/dev/null; ` +
          `export GIT_INDEX_FILE=${index}; git add -A && git write-tree`,
      ],
      { record: false, timeoutMs: 60_000 },
    );
    const id = result.stdout.trim();
    return result.exitCode === 0 && /^[0-9a-f]{40,64}$/.test(id) ? id : null;
  }

  async diff() {
    const found = await this.bench.one({
      op: "diff",
      maxChars: MAX_PATCH_CHARS + CREDENTIAL_CHARS,
    });
    if (found)
      return {
        stat: this.redact(found.stat),
        patch: this.redact(found.patch).slice(0, MAX_PATCH_CHARS),
        untracked: found.untracked.map((line) => this.redact(line)),
      };
    // This runs in the background after an edit. Without its optional locks
    // it cannot get in the way of a commit the agent makes meanwhile.
    const git = (...args: string[]) =>
      this.whole("git", ["--no-optional-locks", "--no-pager", ...args]);
    const changes = async (form: string) => {
      const result = await git("diff", form, START_REF, "--");
      return result.exitCode === 0 ? result : git("diff", form);
    };
    const [stat, patch, untracked] = (
      await Promise.all([
        changes("--stat"),
        changes("--no-color"),
        git("ls-files", "--others", "--exclude-standard"),
      ])
    ).map((result) => this.redact(result.stdout));
    return {
      stat: stat!,
      patch: patch!.slice(0, MAX_PATCH_CHARS),
      untracked: untracked!.split("\n").filter(Boolean),
    };
  }

  async fileExists(path: string) {
    try {
      const relative = await this.resolve(path);
      return (
        (await this.exec("test", ["-f", relative], { record: false }))
          .exitCode === 0
      );
    } catch {
      return false;
    }
  }

  static secretEnvNames() {
    return SECRET_ENV_NAMES;
  }
}

/** What `git lfs install --local --skip-smudge` writes. */
const LFS_SKIP_SMUDGE = "git-lfs smudge --skip -- %f";
const LFS_SKIP_PROCESS = "git-lfs filter-process --skip";

/**
 * Clone into the workspace. Public repositories need nothing; a private one
 * gets a token through the environment of this single command, read by a
 * credential helper, so it never appears in an argument, a log line or the
 * repository's config.
 */
export async function cloneRepository(
  workspace: CodingWorkspace,
  input: { url: string; branch?: string; token?: string; depth?: number },
) {
  const url = canonicalGithubCloneUrl(input.url);
  const branch = cloneBranch(input.branch);
  const args = [
    "-c",
    "credential.helper=",
    ...(input.token
      ? [
          "-c",
          "credential.helper=!f() { echo username=x-access-token; echo password=$GIT_TOKEN; }; f",
        ]
      : []),
    "clone",
    // Large files kept with Git LFS stay pointer files, in this clone and in
    // every later checkout of it: their storage host is outside the
    // workspace's allowlist, and on 2026-12-16 a game repository's checkout
    // waited on it until the request was cut. Code work does not need them.
    "-c",
    `filter.lfs.smudge=${LFS_SKIP_SMUDGE}`,
    "-c",
    `filter.lfs.process=${LFS_SKIP_PROCESS}`,
    "--depth",
    cloneDepth(input.depth),
    ...(branch ? ["--branch", branch] : []),
    "--",
    url,
    REPO_DIR,
  ];
  return workspace.exec("git", args, {
    cwd: ".",
    timeoutMs: 180_000,
    env: {
      GIT_LFS_SKIP_SMUDGE: "1",
      ...(input.token ? { GIT_TOKEN: input.token } : {}),
    },
  });
}

/** Initialise a repository from files, for fixtures and scratch work. */
export async function initRepository(
  workspace: CodingWorkspace,
  files: Array<{ path: string; content: string }>,
) {
  // The folder is made by git, as a clone makes it: git never waits for a
  // dependency install, `mkdir` does (exec's awaitInstall), and that wait
  // runs inside `repo` -- before it existed. Vercel refuses to start a
  // process in a missing folder, so every demo-project run failed with
  // "chdir repo: no such file or directory" (live 2026-12-07), and nothing
  // noticed, because no step's exit code was checked.
  const check = (
    step: string,
    result: { exitCode: number | null; stderr: string },
  ) => {
    if (result.exitCode !== 0)
      throw new Error(`init_failed:${step}:${result.stderr.slice(-200)}`);
  };
  check(
    "init",
    await workspace.exec("git", ["init", "-q", "-b", "main", REPO_DIR], {
      cwd: ".",
    }),
  );
  await workspace.handle.writeFiles(
    files.map((file) => ({
      path: `${REPO_DIR}/${file.path}`,
      content: file.content,
    })),
  );
  check(
    "add",
    await workspace.exec("git", [
      "-c",
      "user.email=agent@osirus.local",
      "-c",
      "user.name=Osirus",
      "add",
      "-A",
    ]),
  );
  check(
    "commit",
    await workspace.exec("git", [
      "-c",
      "user.email=agent@osirus.local",
      "-c",
      "user.name=Osirus",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "initial state",
    ]),
  );
}
