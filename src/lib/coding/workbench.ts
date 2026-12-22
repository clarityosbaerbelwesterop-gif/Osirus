import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { CommandResult, SandboxHandle } from "../sandbox/driver";

// The workbench: a small Rust program (native/workbench) that runs next to
// the repository and does a workspace's file work in one call each.
//
// A call to a workspace is a request of about 150 ms. With the usual
// commands a read takes two of them, an edit five and a test run six. Where
// the program cannot run, `run` answers null and the caller uses those
// commands: nothing depends on it.
//
// Its answers are as untrusted as any output of the workspace, where the
// agent's own commands run: their shape is checked here, and
// CodingWorkspace redacts them.

/** Where the build keeps the program (next.config.ts ships it). */
const PROGRAM = "native/workbench/dist/workbench";
/** Linux takes 128 KB in one argument; the rest is margin. */
const MAX_REQUEST_BYTES = 100_000;

const text = z.object({ content: z.string() });
const RESULTS = {
  read: text,
  page: text.extend({
    fromLine: z.number(),
    toLine: z.number(),
    totalLines: z.number(),
    nextLine: z.number().nullable(),
    cut: z.boolean(),
  }),
  write: z.object({}),
  replace: z.object({ replacedAt: z.number(), line: z.number() }),
  tree: z.object({ paths: z.array(z.string()) }),
  search: z.object({ matches: z.array(z.string()) }),
  diff: z.object({
    stat: z.string(),
    patch: z.string(),
    untracked: z.array(z.string()),
  }),
  job_wait: z.discriminatedUnion("kind", [
    z.object({ kind: z.enum(["running", "lost"]) }),
    z.object({
      kind: z.literal("done"),
      exitCode: z.number().nullable(),
      startedAt: z.number().nullable(),
      endedAt: z.number().nullable(),
      stdout: z.string(),
      stderr: z.string(),
    }),
  ]),
};

type Kind = keyof typeof RESULTS;
export type Op =
  | { op: "read"; path: string; maxBytes: number }
  | {
      op: "page";
      path: string;
      fromLine: number;
      maxChars: number;
      maxBytes: number;
    }
  | { op: "write"; path: string; content: string }
  | {
      op: "replace";
      path: string;
      search: string;
      replacement: string;
      maxBytes: number;
    }
  | {
      op: "tree";
      path: string;
      depth: number;
      filesOnly: boolean;
      limit: number;
    }
  | {
      op: "search";
      text: string;
      path: string;
      perFile: number;
      limit: number;
      lineChars: number;
    }
  | { op: "diff"; maxChars: number }
  | { op: "job_wait"; dir: string; ticket: string; waitMs: number };
export type Job = {
  op: "job_run";
  dir: string;
  ticket: string;
  cmd: string;
  args: string[];
  cwd: string;
  timeoutS: number;
  outputBytes: number;
  retentionMin: number;
};
/** What an operation gives, or the refusal it ends with. */
export type Answer<K extends Kind> =
  { ok: z.infer<(typeof RESULTS)[K]> } | { error: string };

const responseSchema = z.object({
  version: z.literal(1),
  results: z.array(
    z.union([z.object({ ok: z.unknown() }), z.object({ error: z.string() })]),
  ),
});

type Program = { bytes: Uint8Array; name: string };
let loaded: Promise<Program | null> | undefined;

/** The program and the name it gets in a workspace, one for each version. */
function program() {
  loaded ??= readFile(join(process.cwd(), PROGRAM)).then(
    (bytes) => ({
      bytes,
      name: `.osirus/workbench-${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}`,
    }),
    () => null,
  );
  return loaded;
}

/** env(1): the program is not there, or not for this machine. */
const DID_NOT_RUN = new Set([126, 127]);
/** The program could not read the request, and did nothing. */
const UNREADABLE = 2;

export class Workbench {
  private upload: Promise<boolean> | null = null;
  /** Null until a call has shown whether the program runs here. */
  private works: boolean | null =
    process.env.OSIRUS_WORKBENCH === "off" ? false : null;

  constructor(
    private readonly handle: SandboxHandle,
    /** The repository's folder, in which the program works. */
    private readonly cwd: string,
  ) {}

  /** Put the program into the workspace, once. A new one needs it soon. */
  install() {
    this.upload ??= program()
      .then(async (found) => {
        if (!found || this.works === false) return false;
        await this.handle.writeFiles([
          { path: found.name, content: found.bytes, mode: 0o755 },
        ]);
        return true;
      })
      .catch(() => false);
    return this.upload;
  }

  /** One operation. Throws its refusal; null where the program cannot run. */
  async one<K extends Op["op"]>(
    op: Extract<Op, { op: K }>,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ) {
    const answers = await this.run<K>([op], options);
    if (!answers) return null;
    const [answer] = answers;
    if ("error" in answer!) throw new Error(answer.error);
    return answer!.ok;
  }

  /** Several operations of one kind in one call, answered in their order. */
  async run<K extends Op["op"]>(
    ops: Array<Extract<Op, { op: K }>>,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<Answer<K>[] | null> {
    const request = JSON.stringify({ ops });
    if (Buffer.byteLength(request) > MAX_REQUEST_BYTES) return null;
    const result = await this.call(request, options);
    if (!result || result.exitCode === UNREADABLE) return null;
    const answers = result.exitCode === 0 ? parsed(result.stdout, ops) : null;
    // A read is simply done again. A change may have happened: say so.
    if (!answers && ops.some(({ op }) => op === "write" || op === "replace"))
      throw new Error("workspace_change_unconfirmed");
    return answers;
  }

  /**
   * Run a job in the background and wait for its end. Both go out at the
   * same moment: the job leaves its ticket when it is under way, and the
   * waiting side looks for that first. Null where the program does not run,
   * which is settled before: a detached start that fails goes unnoticed.
   */
  async job(
    job: Omit<Job, "op" | "ticket">,
    waitMs: number,
    signal?: AbortSignal,
  ) {
    if (this.works === null) await this.call('{"ops":[]}', { signal });
    const found = await program();
    const ticket = randomUUID();
    const request = JSON.stringify({
      ops: [{ op: "job_run", ticket, ...job }],
    });
    if (
      !this.works ||
      !found ||
      !this.handle.startBackground ||
      Buffer.byteLength(request) > MAX_REQUEST_BYTES
    )
      return null;
    const [state] = await Promise.all([
      this.one<"job_wait">(
        { op: "job_wait", dir: job.dir, ticket, waitMs },
        { timeoutMs: waitMs + 30_000, signal },
      ),
      this.handle.startBackground({
        cmd: "env",
        args: [`../${found.name}`, request],
        cwd: this.cwd,
      }),
    ]);
    return state;
  }

  private async call(
    request: string,
    options: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<CommandResult | null> {
    const found = await program();
    if (!found || this.works === false) return null;
    if (this.upload) await this.upload;
    // Through env(1), which finds the program from the repository's folder.
    const attempt = () =>
      this.handle.runCommand({
        cmd: "env",
        args: [`../${found.name}`, request],
        cwd: this.cwd,
        timeoutMs: options.timeoutMs ?? 180_000,
        signal: options.signal,
      });
    let result = await attempt();
    if (DID_NOT_RUN.has(result.exitCode ?? 0) && this.works === null) {
      // A workspace from before this version, or one that lost the file.
      this.upload = null;
      if (await this.install()) result = await attempt();
    }
    if (DID_NOT_RUN.has(result.exitCode ?? 0)) {
      this.works = false;
      return null;
    }
    if (result.exitCode === 0) this.works = true;
    return result;
  }
}

function parsed<K extends Op["op"]>(
  output: string,
  ops: Array<Extract<Op, { op: K }>>,
): Answer<K>[] | null {
  try {
    const { results } = responseSchema.parse(JSON.parse(output));
    if (results.length !== ops.length) return null;
    return results.map((result, index) =>
      "error" in result
        ? { error: result.error.slice(0, 200) }
        : { ok: RESULTS[ops[index]!.op].parse(result.ok) },
    ) as Answer<K>[];
  } catch {
    return null;
  }
}
