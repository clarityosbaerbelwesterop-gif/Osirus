import "server-only";
import { Sandbox } from "@vercel/sandbox";
import type {
  CommandResult,
  SandboxAvailability,
  SandboxDriver,
  SandboxFile,
  SandboxHandle,
} from "./driver";

// Vercel Sandbox.
//
// Authentication is OIDC federation: inside a Vercel function the platform
// attaches an OIDC token to each request and the SDK exchanges it for sandbox
// credentials. No VERCEL_TOKEN is read here and none belongs in the app
// runtime -- a deployment token is a management credential, and the web
// process has no business holding one.
//
// The default network policy is deny-all. A sandbox that runs code written by
// a model, from an objective typed by a user, does not get outbound network
// access unless something explicitly asks for it and names the hosts.

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
/**
 * How long past its limit a command may take to report back. The sandbox
 * kills it at the limit, but a child that outlives it keeps its output open:
 * on 2026-12-16 a clone's git-lfs child did, the call never returned, and
 * Vercel cut the whole request at 300 s, twice in a row for the same run.
 */
const REPORT_GRACE_MS = 10_000;

/**
 * Frankfurt, like the app's functions and database: code, files and
 * outputs of every sandbox (bots' computers, Code workspaces, "Ausführen")
 * stay in the EU. The SDK's own default is iad1 (USA).
 */
export const SANDBOX_REGION = "fra1";

export type SandboxCredentials = {
  token: string;
  teamId: string;
  projectId: string;
};

class VercelSandboxHandle implements SandboxHandle {
  constructor(
    private readonly sandbox: Sandbox,
    /** Created for one use: stopping it deletes it, nothing is kept. */
    private readonly throwaway = false,
  ) {}

  /** The sandbox's unique name within the project. */
  get sandboxId() {
    return this.sandbox.name;
  }

  async writeFiles(files: SandboxFile[]) {
    await this.sandbox.writeFiles(
      files.map((file) => ({
        path: file.path,
        content:
          typeof file.content === "string"
            ? Buffer.from(file.content, "utf8")
            : Buffer.from(file.content),
        ...(file.mode ? { mode: file.mode } : {}),
      })),
    );
  }

  async setNetwork(network: { internet: true } | { allow: string[] }) {
    const wanted =
      "internet" in network ? "allow-all" : { allow: network.allow };
    const current = this.sandbox.networkPolicy;
    if (JSON.stringify(current) === JSON.stringify(wanted)) return;
    await this.sandbox.update({ networkPolicy: wanted });
  }

  async readFile(path: string) {
    return (await this.readBytes(path))?.toString("utf8") ?? null;
  }

  async readBytes(path: string) {
    return this.sandbox.readFileToBuffer({ path });
  }

  async listFiles(path: string) {
    const result = await this.runCommand({
      cmd: "ls",
      args: ["-1A", path],
      timeoutMs: 15_000,
    });
    if (result.exitCode !== 0) return [];
    return result.stdout.split("\n").filter(Boolean);
  }

  async runCommand(input: {
    cmd: string;
    args?: string[];
    cwd?: string;
    env?: Record<string, string>;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<CommandResult> {
    const startedAt = Date.now();
    const printable = [input.cmd, ...(input.args ?? [])].join(" ");
    const limitMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const abort = new AbortController();
    const signal = input.signal
      ? AbortSignal.any([input.signal, abort.signal])
      : abort.signal;
    const run = (async (): Promise<CommandResult> => {
      const finished = await this.sandbox.runCommand({
        cmd: input.cmd,
        args: input.args,
        cwd: input.cwd,
        env: input.env,
        timeoutMs: limitMs,
        signal,
      });
      const [stdout, stderr] = await Promise.all([
        finished.stdout(),
        finished.stderr(),
      ]);
      return {
        command: printable,
        exitCode: finished.exitCode,
        stdout,
        stderr,
        durationMs: finished.durationMs ?? Date.now() - startedAt,
      };
    })();
    // Settled by the deadline below, a late failure has nobody to tell.
    run.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<CommandResult>((resolve) => {
      timer = setTimeout(() => {
        abort.abort(new Error("command_deadline"));
        resolve({
          command: printable,
          exitCode: null,
          stdout: "",
          stderr: `timed out: no result after ${Math.round(limitMs / 1000)} s`,
          durationMs: Date.now() - startedAt,
        });
      }, limitMs + REPORT_GRACE_MS);
    });
    try {
      return await Promise.race([run, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  previewUrl(port: number) {
    try {
      return this.sandbox.domain(port);
    } catch {
      return null;
    }
  }

  async stop() {
    // A throwaway sandbox (a chat code run, a check) is deleted, not stopped:
    // a stopped one keeps its name, and before 2026-11-24 a snapshot too.
    if (this.throwaway) {
      await this.destroy().catch(() => this.sandbox.stop());
      return;
    }
    await this.sandbox.stop().catch(() => undefined);
  }

  async startBackground(input: {
    cmd: string;
    args?: string[];
    cwd?: string;
    env?: Record<string, string>;
  }) {
    await this.sandbox.runCommand({
      cmd: input.cmd,
      args: input.args,
      cwd: input.cwd,
      ...(input.env ? { env: input.env } : {}),
      detached: true,
    });
  }

  async keepAlive(ms: number) {
    await this.sandbox.extendTimeout(ms);
  }

  async snapshot() {
    const snapshot = await this.sandbox.snapshot();
    return { snapshotId: snapshot.snapshotId };
  }

  async destroy() {
    await this.sandbox.delete({ deleteOrphanSnapshots: true });
  }
}

/** Session states a throwaway sandbox can still be used in. */
const LIVE = new Set(["pending", "running"]);

/**
 * Reattach to a sandbox a previous stage created, by its name.
 *
 * A persistent sandbox that was stopped resumes from its last filesystem
 * state; one that was deleted, or never persistent and has timed out, is gone
 * and this returns null rather than a fresh empty VM under the old name.
 */
export async function reattachVercelSandbox(
  name: string,
  credentials?: SandboxCredentials,
): Promise<SandboxHandle | null> {
  try {
    const sandbox = await Sandbox.get({
      name,
      resume: true,
      ...(credentials ?? {}),
    } as never);
    // A non-persistent one is deleted when it stops, as when it was made.
    // One that is stopping (being deleted) is gone already: production
    // 2026-11-25 reattached a machine a chat answer had just deleted, and
    // the next command failed with "Vercel Sandbox not found".
    if (sandbox.persistent === false && !LIVE.has(String(sandbox.status)))
      return null;
    return new VercelSandboxHandle(sandbox, sandbox.persistent === false);
  } catch {
    return null;
  }
}

export class VercelSandboxDriver implements SandboxDriver {
  readonly id = "vercel";

  /**
   * Constructed only after resolveSandbox() has found either an OIDC token on
   * the request or explicit CI credentials, so it reports configured. Which
   * of the two authenticated it is recorded, because they are different
   * trust paths and the evidence should say which one ran.
   */
  constructor(private readonly credentials?: SandboxCredentials) {}

  availability(): SandboxAvailability {
    return {
      configured: true,
      driver: this.id,
      reason: this.credentials
        ? "Vercel Sandbox with CI-scoped credentials."
        : "Vercel Sandbox via OIDC federation.",
    };
  }

  async create(input: {
    name?: string;
    persistent?: boolean;
    ports?: number[];
    timeoutMs?: number;
    allowedDomains?: string[];
    internet?: boolean;
    signal?: AbortSignal;
  }): Promise<SandboxHandle> {
    const sandbox = await Sandbox.create({
      ...(this.credentials ?? {}),
      ...(input.name ? { name: input.name } : {}),
      // A persistent workspace keeps its filesystem as a snapshot between
      // sessions; those snapshots expire after a week rather than accruing.
      // Everything else says so explicitly: since SDK 4 the API's default
      // is persistent, and every throwaway code run left an 830 MB snapshot
      // for 30 days until the Hobby snapshot storage was full and no
      // sandbox could start (production, 2026-11-20 to 2026-11-24).
      ...(input.persistent
        ? { persistent: true, snapshotExpiration: 7 * 24 * 60 * 60 * 1000 }
        : { persistent: false }),
      region: SANDBOX_REGION,
      signal: input.signal,
      timeout: input.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      ports: input.ports,
      // "deny-all" is the default rather than a hardening option. A sandbox
      // running model-written code from a user-typed objective gets outbound
      // access only when a caller names the hosts it needs.
      networkPolicy: input.internet
        ? "allow-all"
        : input.allowedDomains?.length
          ? { allow: input.allowedDomains }
          : "deny-all",
    });
    return new VercelSandboxHandle(sandbox, !input.persistent);
  }

  reattach(name: string) {
    return reattachVercelSandbox(name, this.credentials);
  }

  /**
   * A persistent sandbox keeps an ~850 MB snapshot for a week after it
   * stops; deleting it with its orphaned snapshots frees that storage at
   * once (coding/release.ts). `resume: false` so the VM is not started just
   * to be deleted.
   */
  async remove(name: string) {
    let sandbox: Sandbox;
    try {
      sandbox = await Sandbox.get({
        name,
        resume: false,
        ...(this.credentials ?? {}),
      } as never);
    } catch (error) {
      return notFound(error);
    }
    await sandbox.delete({ deleteOrphanSnapshots: true });
    return true;
  }
}

/** The provider answered that no sandbox has this name. */
function notFound(error: unknown) {
  const status = (error as { response?: { status?: number } } | null)?.response
    ?.status;
  return status === 404;
}
