import type { SandboxDriver } from "../sandbox/driver";
import {
  checkSequence,
  discoverCommands,
  type DiscoveredCommand,
} from "./commands";
import { analyzeFailure, type FailureAnalysis } from "./failure";
import { buildRepositoryMap, readMapInputs } from "./repo-map";
import {
  buildSoftwareWorldModel,
  readWorldModelInputs,
  type SoftwareWorldModel,
} from "./software-world-model";
import {
  toLogEntry,
  workspaceName,
  type WorkspaceRecord,
  type WorkspaceRecordStore,
} from "./store";
import {
  cloneRepository,
  CodingWorkspace,
  initRepository,
  MAX_PATCH_CHARS,
  REPO_DIR,
} from "./workspace";

// A coding workspace across stages.
//
// Opening creates (or reattaches to) a persistent sandbox named after the run,
// clones or initialises the repository, maps it and discovers its commands,
// and writes the record. Every later stage reattaches by that name. Nothing
// here decides what to change -- that is the agent loop -- it owns the
// lifecycle and the evidence: the command log, the diff, the file tree.

export const PREVIEW_PORT = 4173;

/** Hosts a workspace may reach: package registries and GitHub, nothing else. */
export const WORKSPACE_ALLOWED_DOMAINS = [
  "registry.npmjs.org",
  "pypi.org",
  "files.pythonhosted.org",
  "github.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
  "crates.io",
  "static.crates.io",
  "index.crates.io",
  "proxy.golang.org",
  "sum.golang.org",
];

export { repositoryInObjective } from "./repository-ref";

export type CheckRun = {
  phase: DiscoveredCommand["phase"];
  command: string;
  source: string;
  exitCode: number | null;
  durationMs: number;
  stdout: string;
  stderr: string;
  analysis: FailureAnalysis | null;
};

export class WorkspaceSession {
  /** How much of the workspace's command log is already in the record. */
  private loggedUpTo = 0;
  /** The software model, or its building; null once the files changed. */
  private model: Promise<SoftwareWorldModel | null> | null = null;
  /** The refresh that runs, and the one that follows it. */
  private refreshing: Promise<void> | null = null;
  private refreshNext: Promise<void> | null = null;

  private constructor(
    readonly workspace: CodingWorkspace,
    readonly record: WorkspaceRecord,
    private readonly store: WorkspaceRecordStore,
  ) {}

  get commands() {
    return this.record.commands;
  }

  /**
   * Wrap an already reattached handle and its stored record. The record
   * holds the tree and the diff of the last refresh, so nothing is read here:
   * every stage and every slice starts with this. Only the preview's address
   * can be another one: a workspace that slept wakes on a new machine.
   */
  static async attach(
    handle: import("../sandbox/driver").SandboxHandle,
    record: WorkspaceRecord,
    store: WorkspaceRecordStore,
  ) {
    const session = new WorkspaceSession(
      new CodingWorkspace(handle),
      { ...record, status: "ready" },
      store,
    );
    session.record.previewUrl =
      handle.previewUrl(PREVIEW_PORT) ?? session.record.previewUrl;
    await store.save(session.record);
    return session;
  }

  /**
   * Create the workspace for a run, or reattach to the one that exists.
   *
   * A record whose sandbox is gone (deleted, expired, never persisted) is
   * reported as such -- the caller decides whether to recreate -- rather than
   * silently replaced by an empty VM that looks like the old one.
   */
  static async open(input: {
    driver: SandboxDriver;
    store: WorkspaceRecordStore;
    runId: string;
    repository?: string | null;
    branch?: string | null;
    readToken?: string | null;
    fixture?: Array<{ path: string; content: string }>;
    install?: boolean;
    /** Build the software model at once; else when it is first asked for. */
    worldModel?: boolean;
    /**
     * The run works on the agent engine (lib/engine): its port is exposed
     * and the relay it calls for models is reachable.
     */
    engine?: { port: number; allowHosts: string[] } | null;
    signal?: AbortSignal;
  }): Promise<{ session: WorkspaceSession; created: boolean }> {
    const existing = await input.store.load(input.runId);
    const secrets = input.readToken ? [input.readToken] : [];
    if (existing && existing.status !== "destroyed" && input.driver.reattach) {
      const handle = await input.driver.reattach(existing.handle);
      // A workspace whose set-up failed or never finished holds no
      // repository. Reattaching it as ready handed the next attempt an
      // empty machine; it is deleted and built again under the same name.
      const unfinished =
        existing.status === "failed" || existing.status === "creating";
      if (handle && unfinished)
        await (handle.destroy ? handle.destroy() : handle.stop()).catch(
          () => undefined,
        );
      else if (handle) {
        const session = new WorkspaceSession(
          new CodingWorkspace(handle, secrets),
          { ...existing, status: "ready" },
          input.store,
        );
        await input.store.save(session.record);
        return { session, created: false };
      }
    }

    const name = workspaceName(input.runId);
    const handle = await input.driver.create({
      name,
      persistent: true,
      ports: input.engine ? [PREVIEW_PORT, input.engine.port] : [PREVIEW_PORT],
      timeoutMs: 30 * 60 * 1000,
      allowedDomains: input.engine
        ? [
            ...new Set([
              ...WORKSPACE_ALLOWED_DOMAINS,
              ...input.engine.allowHosts,
            ]),
          ]
        : WORKSPACE_ALLOWED_DOMAINS,
      signal: input.signal,
    });
    const workspace = new CodingWorkspace(handle, secrets);
    const record: WorkspaceRecord = {
      runId: input.runId,
      driver: input.driver.id,
      handle: handle.sandboxId,
      status: "creating",
      repository: input.repository ?? null,
      branch: input.branch ?? null,
      repositoryMap: null,
      softwareWorldModel: null,
      commands: [],
      commandLog: [],
      fileTree: [],
      diff: null,
      previewUrl: null,
      snapshotId: null,
    };
    await input.store.save(record);
    const session = new WorkspaceSession(workspace, record, input.store);

    try {
      // While the repository is cloned; the first read waits for it.
      void workspace.bench.install();
      if (input.repository) {
        const clone = await cloneRepository(workspace, {
          url: input.repository,
          branch: input.branch ?? undefined,
          token: input.readToken ?? undefined,
        });
        if (clone.exitCode !== 0)
          throw new Error(`clone_failed:${clone.stderr.slice(-200)}`);
      } else {
        await initRepository(workspace, input.fixture ?? []);
      }
      const [head, { map, contents, files }] = await Promise.all([
        workspace.exec("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
          record: false,
        }),
        buildRepositoryMap(workspace),
        workspace.markStart(),
      ]);
      record.branch ??= head.exitCode === 0 ? head.stdout.trim() || null : null;
      record.repositoryMap = map;
      record.commands = discoverCommands(map, contents, files);
      if (input.worldModel) await session.worldModel(files);
      record.status = "ready";
      if (input.install !== false) {
        const install = record.commands.find(
          (command) => command.phase === "install",
        );
        // In the background where the driver allows it: the model starts
        // reading and planning at once, and the first command that needs
        // the dependencies waits for them (CodingWorkspace.awaitInstall).
        if (
          install &&
          !(await workspace.startInstall(install.cmd, install.args))
        )
          await workspace.exec(install.cmd, install.args, {
            timeoutMs: 600_000,
            signal: input.signal,
          });
      }
      await session.refresh();
    } catch (error) {
      record.status = "failed";
      record.commandLog = workspace.log.map(toLogEntry);
      await input.store.save(record);
      throw error;
    }
    return { session, created: true };
  }

  /**
   * The software model of the repository, built when something asks for it.
   *
   * It reads up to 120 files, each two calls to the workspace. Built at
   * every open, slice, edit and check, it was most of the time a workspace
   * took to open (production: 44 s at the median, 142 s at worst), and no
   * later stage could see it: it is not stored.
   */
  worldModel(files?: string[]) {
    this.model ??= this.readModel(files).catch((error: unknown) => {
      this.model = null;
      throw error;
    });
    return this.model;
  }

  private async readModel(files?: string[]) {
    const { record } = this;
    if (!record.repositoryMap) return null;
    const tree =
      files ?? (await this.workspace.tree(".", 8, { filesOnly: true }));
    const [manifests, sources] = await Promise.all([
      readMapInputs(this.workspace, tree),
      readWorldModelInputs(this.workspace, tree),
    ]);
    record.softwareWorldModel = {
      ...buildSoftwareWorldModel({
        files: tree,
        contents: { ...manifests, ...sources },
        map: record.repositoryMap,
      }),
      builtAt: new Date().toISOString(),
    };
    return record.softwareWorldModel;
  }

  /**
   * Re-read tree, diff and command log. An edit asks for this and does not
   * wait: calls that come while one runs share the next one, so an older
   * reading never overwrites a newer one.
   */
  refresh(): Promise<void> {
    this.model = null;
    if (!this.refreshing) {
      this.refreshing = this.readState().finally(() => {
        this.refreshing = null;
      });
      return this.refreshing;
    }
    this.refreshNext ??= this.refreshing
      .catch(() => undefined)
      .then(() => {
        this.refreshNext = null;
        return this.refresh();
      });
    return this.refreshNext;
  }

  private async readState() {
    const [tree, diff] = await Promise.all([
      this.workspace.tree(".", 6).catch(() => this.record.fileTree),
      this.workspace.diff().catch(() => null),
    ]);
    this.record.fileTree = tree;
    if (diff) {
      const cut =
        diff.patch.length >= MAX_PATCH_CHARS
          ? "\n# Hier gekürzt: Die Änderungen sind länger als die Anzeige.\n"
          : "";
      const untracked = diff.untracked.length
        ? `\n# Untracked files\n${diff.untracked.map((file) => `+ ${file}`).join("\n")}\n`
        : "";
      this.record.diff =
        `${diff.patch}${cut}${untracked}`.slice(0, 400_000) || null;
    }
    this.record.commandLog = [
      ...this.record.commandLog,
      ...this.workspace.log.slice(this.loggedUpTo).map(toLogEntry),
    ].slice(-60);
    this.loggedUpTo = this.workspace.log.length;
    this.record.previewUrl =
      this.workspace.handle.previewUrl(PREVIEW_PORT) ?? this.record.previewUrl;
    await this.store.save(this.record);
  }

  /**
   * Run the repository's own checks in order and keep every result.
   *
   * Stops at the first failing phase: a type error makes the test run's
   * failures noise. The phases not reached are simply absent from the result,
   * and the verifier treats absent as not run.
   */
  async runChecks(
    signal?: AbortSignal,
    /**
     * What the results belong to (the checks stage). Each phase runs as a
     * job under it: when the slice ends mid-way, the next one reuses the
     * phases that finished and waits for the one still running. Without a
     * key nothing is reused.
     */
    key = `checks:${crypto.randomUUID()}`,
    /**
     * A red format or lint check says nothing about the ones after it: with
     * this they run too, and whoever repairs sees it all at once.
     */
    { styleTogether = false } = {},
  ): Promise<CheckRun[]> {
    const runs: CheckRun[] = [];
    for (const command of checkSequence(this.record.commands)) {
      const record = await this.workspace.runJob(command.cmd, command.args, {
        key,
        timeoutMs: 600_000,
        signal,
      });
      runs.push({
        phase: command.phase,
        command: record.command,
        source: command.source,
        exitCode: record.exitCode,
        durationMs: record.durationMs,
        stdout: record.stdout.slice(-4_000),
        stderr: record.stderr.slice(-4_000),
        analysis: analyzeFailure(record),
      });
      const style = command.phase === "format" || command.phase === "lint";
      if (record.exitCode !== 0 && !(styleTogether && style)) break;
    }
    await this.refresh();
    return runs;
  }

  /** Persist the final state and stop the VM; a persistent sandbox keeps its files. */
  async finalize({ snapshot = false } = {}) {
    await this.refresh();
    if (snapshot && this.workspace.handle.snapshot) {
      const { snapshotId } = await this.workspace.handle.snapshot();
      this.record.snapshotId = snapshotId;
    } else {
      await this.workspace.handle.stop();
    }
    this.record.status = "stopped";
    await this.store.save(this.record);
  }

  async destroy() {
    await this.workspace.handle.destroy?.();
    this.record.status = "destroyed";
    await this.store.save(this.record);
  }
}

export { REPO_DIR };
