import type { ModelRole } from "../models/provider";
import {
  defineNode,
  validateGraph,
  type WorkflowGraph,
} from "../runtime/graph";
import { DEFAULT_RUN_BUDGET, workCalls } from "../runtime/run-budget";
import type { Capability } from "../runtime/types";
import {
  commandCheck,
  secretLeakCheck,
  structureCheck,
} from "../verification/checks";
import { BaseArm, readState, sandboxDriver, sliceDeadlineAbort } from "./base";
import type {
  ArmId,
  ArmStageContext,
  RoutingInput,
  StageOutcome,
} from "./types";
import type { RepositoryMap } from "../coding/repo-map";
import { readSelfCheck, repairTask } from "../coding/self-check";
import { checkPhaseLabel, counted } from "../ui/labels";
import { renderSoftwareWorldModel } from "../coding/software-world-model";
import {
  evaluateReproductionGate,
  isBugClassTask,
  mergeReproductionArtifacts,
  type ReproductionArtifact,
} from "../coding/reproduction";
import { allowedHiddenTestCommand } from "../coding/hidden-command";
import type { RuntimePolicy } from "../strategy/runtime";
import { policyOfStage } from "../strategy/runtime";
import { DEMO_FILES } from "../coding/demo-project";

type CommandEvidence = {
  command: string;
  exitCode: number | null;
  stdout?: string;
  stderr?: string;
};

const FENCE = /```([a-z0-9+#.-]*)\n([\s\S]*?)```/g;

export function extractCodeBlocks(answer: string) {
  const blocks: Array<{ language: string; code: string }> = [];
  for (const match of answer.matchAll(FENCE)) {
    blocks.push({ language: match[1] || "text", code: match[2] ?? "" });
  }
  return blocks;
}

const PATH_LINE =
  /(?:^|\n)[^\n]{0,80}?[`*\s(]((?:[\w.-]+\/)*[\w.-]+\.[a-z0-9]{1,8})[`*\s):]{0,3}[^\n]{0,20}\n+```/gi;

/**
 * Pair each code block with the file path named above it.
 *
 * The answering stage is told to name the path immediately above each block.
 * A block with no path is still returned, under a generated name, because
 * dropping it would quietly reduce what gets checked.
 */
export function extractFiles(answer: string) {
  const blocks = extractCodeBlocks(answer);
  const paths: string[] = [];
  for (const match of answer.matchAll(PATH_LINE)) {
    if (match[1]) paths.push(match[1]);
  }
  return blocks.map((block, index) => ({
    path: paths[index] ?? `generated/block-${index + 1}.${block.language}`,
    content: block.code,
    language: block.language,
  }));
}

/** Languages a syntax check exists for in the sandbox image. */
const SYNTAX_CHECKS: Array<[RegExp, (path: string) => [string, string[]]]> = [
  [/\.(js|mjs|cjs)$/i, (path) => ["node", ["--check", path]]],
  [/\.py$/i, (path) => ["python3", ["-m", "py_compile", path]]],
];

export function syntaxCheckFor(path: string) {
  for (const [pattern, build] of SYNTAX_CHECKS) {
    if (pattern.test(path)) return build(path);
  }
  return null;
}

/** What the run state remembers about the workspace between stages. */
export type WorkspaceState =
  | { status: "NOT_CONFIGURED" | "FAILED" | "LOST"; reason: string }
  | {
      status: "ready" | "stopped";
      driver: string;
      handle: string;
      repository: string | null;
      branch: string | null;
      commands: import("../coding/commands").DiscoveredCommand[];
      languages: string[];
      frameworks: string[];
    };

const CLAIMS_TESTS_PASS =
  /\b(all )?(the )?tests? (now )?(pass(es|ed|ing)?|are (green|passing)|succeed(ed|s)?)\b|\btests? (run )?green\b/i;
const CLAIMS_BUILD_PASS =
  /\bbuild (now )?(pass(es|ed)?|succeed(s|ed)?|is green|works)\b|\bbuilds? (cleanly|successfully)\b/i;

/** What a cloud agent's run does on top; null for every other Code run. */
async function cloudAgentOf(context: ArmStageContext, runInput: unknown) {
  const { cloudAgentWork } = await import("../cloud-agents/run-work");
  return cloudAgentWork(context, runInput);
}

/** Tries to open a chosen repository's workspace before the run stops. */
const WORKSPACE_OPEN_ATTEMPTS = 3;

/**
 * Workers in a row a stage of a Code run may lose before the loss counts as
 * its failure. A function that crashes or is stopped takes the stage's lease
 * with it; the work so far is in the workspace and the last checkpoint.
 */
export const MAX_LOST_WORKERS = 3;
/**
 * Slices of up to four minutes the work in the repository may take: more
 * than the longest run's time (runtime/run-budget.ts) ever needs, so what
 * ends the work is its time, its calls or its own answer.
 */
const WORK_SLICES = 400;

/**
 * The coding arm works in a real repository.
 *
 * With a sandbox, the run gets a persistent workspace: the repository is
 * cloned (or initialised), mapped, and its own commands discovered; the agent
 * loop inspects, edits and runs them; then the repository's checks run once
 * more, independently of anything the model said, and their exit codes are
 * the test and build evidence. Without a sandbox the arm still answers, and
 * the required test and build checks come back inconclusive -- the verdict
 * is "unverified", because code nobody ran has not been shown to work.
 */
export class CodingArm extends BaseArm {
  readonly id: ArmId = "coding";

  canHandle(input: RoutingInput): number {
    const text = input.objective.toLowerCase();
    let score = 0;
    if (
      /\b(code|function|class|refactor|bug|stack ?trace|compile|typescript|javascript|python|rust|go|sql|api|endpoint|implement|patch|diff|repo(sitory)?)\b/.test(
        text,
      )
    ) {
      score += 0.5;
    }
    if (
      /```|\bnpm\b|\byarn\b|\bpytest\b|\bcargo\b|\bgit\b|github\.com\//.test(
        text,
      )
    ) {
      score += 0.25;
    }
    if (/\b(write|fix|add|change|migrate|rename|test)\b/.test(text)) {
      score += 0.15;
    }
    return Math.min(score, 1);
  }

  protected primaryCapability(): Capability {
    return "coding";
  }

  protected modelRole(): ModelRole {
    return "CODING";
  }

  protected additionalStages() {
    return [
      {
        key: "ground-task",
        name: "Ground the coding task",
        kind: "understand",
      },
    ];
  }

  /**
   * As many calls as the run's effort gives it (runtime/run-budget.ts). A
   * task set to "ultra" used to end after the same 28 tool calls as any.
   */
  protected loopBounds(work?: ArmStageContext["work"]) {
    const calls = workCalls(
      work?.budget?.maxModelCalls ?? DEFAULT_RUN_BUDGET.maxModelCalls,
    );
    return {
      maxSteps: calls - 2,
      maxModelCalls: calls,
      maxToolCalls: calls - 4,
      maxWallMs: 200_000,
      maxConsecutiveFailures: 4,
      yieldOnWallClock: true,
    };
  }

  /**
   * A long task reads its last edits and test runs again, not only the
   * newest six results: more of them while they are small.
   */
  protected observationWindow() {
    return { maxCount: 24, maxChars: 30_000 };
  }

  buildWorkflow(): WorkflowGraph {
    const base = super.buildWorkflow();
    // open-workspace -> answer -> run-checks -> finalize-workspace -> verify.
    // The verifier reads the checks' exit codes, so they run before it; the
    // workspace is stopped (files kept) before verification so a slow verify
    // does not hold a VM.
    const nodes = base.nodes.map((node) => {
      // The step a person watches: the work in their repository, a change
      // or a review alike, not "an answer".
      if (node.key === "answer")
        return defineNode({
          ...node,
          name: "Work in the repository",
          dependsOn: ["open-workspace"],
          retryPolicy: { ...node.retryPolicy, maxSlices: WORK_SLICES },
        });
      if (node.key === "verify")
        return defineNode({ ...node, dependsOn: ["finalize-workspace"] });
      return node;
    });
    nodes.push(
      defineNode({
        key: "open-workspace",
        name: "Open the coding workspace",
        capability: "coding",
        dependsOn: [this.additionalStages().at(-1)?.key ?? "plan"],
        // No workspace is not a failed run: the stage completes without
        // one, and the verdict is capped at unverified. It fails only where
        // the task needs its repository, and then the run stops with it.
        retryPolicy: { maxAttempts: 2, maxSlices: 8 },
        input: { stageKind: "open_workspace", armId: this.id },
      }),
      defineNode({
        key: "run-checks",
        name: "Run the repository's checks",
        capability: "coding",
        dependsOn: ["answer"],
        // The answer stands without them; the verifier then says so.
        failurePolicy: "skip_stage",
        // Four checks of up to ten minutes each, in slices of four.
        retryPolicy: { maxAttempts: 1, maxSlices: 20 },
        input: { stageKind: "run_checks", armId: this.id },
      }),
      defineNode({
        key: "finalize-workspace",
        name: "Save and stop the workspace",
        capability: "coding",
        dependsOn: ["run-checks"],
        failurePolicy: "skip_stage",
        retryPolicy: { maxAttempts: 2, maxSlices: 3 },
        input: { stageKind: "finalize_workspace", armId: this.id },
      }),
    );
    const graph = {
      nodes: nodes.map((node) => ({
        ...node,
        retryPolicy: { ...node.retryPolicy, maxLost: MAX_LOST_WORKERS },
      })),
    };
    validateGraph(graph);
    return graph;
  }

  protected async customStage(context: ArmStageContext) {
    switch (context.work.stageInput.stageKind as string) {
      case "open_workspace":
        return this.openWorkspaceStage(context);
      case "run_checks":
        return this.runChecksStage(context);
      case "finalize_workspace":
        return this.finalizeWorkspaceStage(context);
      case "check_code":
        return this.checkCodeStage(context);
      default:
        return super.customStage(context);
    }
  }

  /**
   * Under a strategy that asks for it, the answering loop is given the
   * repository map up front instead of having to discover it with tree calls.
   */
  protected async policyContext(
    context: ArmStageContext,
    policy: RuntimePolicy,
  ): Promise<string[]> {
    const lines: string[] = [];
    const repoMode = policy.genome.coding?.repoContext ?? "none";
    const worldMode = policy.genome.coding?.worldModel ?? "none";
    const record = await (
      await this.workspaceStore(context)
    )
      .load(context.work.runId)
      .catch(() => null);
    if (repoMode !== "none") {
      const map = record?.repositoryMap;
      if (map) lines.push(renderRepositoryContext(map, repoMode));
    }
    if (worldMode !== "none") {
      const model = record?.softwareWorldModel;
      if (model) lines.push(renderSoftwareWorldModel(model, worldMode));
    }
    if (
      isBugClassTask(context.work.objective) &&
      (policy.genome.coding?.reproduceFirst ?? false)
    ) {
      lines.push(
        "[reproduction policy] Bug-class task: reproduce the failure before patching when workspace tools are available.",
      );
    }
    return lines;
  }

  protected async workspaceStore(context: ArmStageContext) {
    if (context.runtime.stores?.workspace)
      return context.runtime.stores.workspace();
    const { DbWorkspaceStore } = await import("../coding/db-store");
    return new DbWorkspaceStore(context.identity.userId);
  }

  /** Reattach to this run's workspace, or null when there is none to use. */
  protected async reopen(context: ArmStageContext) {
    const state = readState<WorkspaceState | null>(context, "workspace", null);
    if (!state || (state.status !== "ready" && state.status !== "stopped"))
      return null;
    const driver = await sandboxDriver(context);
    if (!driver.availability().configured || !driver.reattach) return null;
    const { WorkspaceSession } = await import("../coding/session");
    const store = await this.workspaceStore(context);
    const record = await store.load(context.work.runId);
    if (!record) return null;
    const handle = await driver.reattach(record.handle);
    if (!handle) {
      context.state.workspace = {
        status: "LOST",
        reason: "The workspace sandbox no longer exists.",
      } satisfies WorkspaceState;
      return null;
    }
    return WorkspaceSession.attach(handle, record, store);
  }

  protected async openWorkspaceStage(
    context: ArmStageContext,
  ): Promise<StageOutcome> {
    const driver = await sandboxDriver(context);
    const availability = driver.availability();
    if (!availability.configured) {
      context.state.workspace = {
        status: "NOT_CONFIGURED",
        reason: availability.reason,
      } satisfies WorkspaceState;
      await context.runtime.activity(
        "workspace.not_configured",
        "Keine Arbeitsumgebung verfügbar",
        { reason: availability.reason },
      );
      return {
        kind: "COMPLETE",
        output: { workspace: "NOT_CONFIGURED", reason: availability.reason },
      };
    }

    const { WorkspaceSession, repositoryInObjective } =
      await import("../coding/session");
    const { codingDemoFromRunInput, codingGrantFromRunInput } =
      await import("../product/coding-grant");
    const runInput = await context.runtime.repository
      .getRunInput(context.work.runId)
      .catch(() => null);
    const grant = codingGrantFromRunInput(runInput);
    // The demo project: built from its files, no GitHub at all.
    const demo = !grant && Boolean(codingDemoFromRunInput(runInput));
    const cloud = await cloudAgentOf(context, runInput);
    // The GitHub grant is read only for a coding-surface run. Agent, chat,
    // and bot runs never reach githubCredential, even if the text names a URL.
    const repository = grant
      ? grant.repository
      : demo
        ? undefined
        : repositoryInObjective(context.work.objective);
    let readToken: string | null = null;
    if (grant) {
      const { githubCredential } = await import("../connectors/github");
      readToken = await githubCredential(
        {
          userId: context.identity.userId,
          organizationId: context.identity.organizationId,
          workspaceId: context.identity.workspaceId,
        },
        "repo:read",
      ).catch(() => null);
    }
    // A run on the agent engine: its workspace exposes the engine's port
    // and may reach the relay (lib/engine).
    const { engineWorkspace } = await import("../engine/coding-engine");
    const engine = await engineWorkspace(context.identity.userId).catch(
      () => null,
    );
    try {
      const before = await cloud?.begin();
      const { session, created } = await WorkspaceSession.open({
        driver,
        store: await this.workspaceStore(context),
        runId: context.work.runId,
        repository,
        branch: before?.branch ?? grant?.branch,
        readToken,
        fixture: repository
          ? undefined
          : (before?.files ??
            (demo
              ? DEMO_FILES
              : (context.runtime.stores?.fixture?.() ??
                fixtureOf(context.work.stageInput)))),
        engine,
        // Only a policy that puts the model in front of the loop needs it now.
        worldModel:
          (policyOfStage(context.work.stageInput).genome.coding?.worldModel ??
            "none") !== "none",
        signal: context.signal,
      });
      await cloud?.opened(session);
      const map = session.record.repositoryMap;
      context.state.workspace = {
        status: "ready",
        driver: driver.id,
        handle: session.record.handle,
        repository: session.record.repository,
        branch: session.record.branch,
        commands: session.commands,
        languages: (map?.languages ?? []).map((entry) => entry.language),
        frameworks: map?.frameworks ?? [],
      } satisfies WorkspaceState;
      await context.runtime.activity(
        created ? "workspace.opened" : "workspace.resumed",
        repository
          ? `Arbeitsumgebung bereit: ${repository}`
          : cloud?.computer
            ? "Computer bereit"
            : "Arbeitsumgebung bereit: neues Repository",
        {
          driver: driver.id,
          commands: session.commands.map(
            (command) =>
              `${command.phase}: ${command.cmd} ${command.args.join(" ")}`,
          ),
          frameworks: map?.frameworks ?? [],
        },
        "user",
      );
      await session.workspace.handle
        .keepAlive?.(10 * 60 * 1000)
        .catch(() => undefined);
      return {
        kind: "COMPLETE",
        output: {
          workspace: "ready",
          driver: driver.id,
          repository,
          commands: session.commands.length,
          fileCount: map?.fileCount ?? 0,
        },
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : "open_failed";
      context.state.workspace = {
        status: "FAILED",
        reason: reason.slice(0, 300),
      } satisfies WorkspaceState;
      await context.runtime.activity(
        "workspace.failed",
        "Die Arbeitsumgebung konnte nicht geöffnet werden",
        { reason: reason.slice(0, 300) },
      );
      // A task in a chosen repository (or the demo project, or a cloud agent
      // on its computer) cannot be done without it: answering anyway gave
      // "Fertig" with an answer that asked for a ZIP file (live 2026-12-07).
      // Try again shortly, then stop with the reason instead.
      if (repository || demo || cloud) {
        if (context.work.attemptNumber < WORKSPACE_OPEN_ATTEMPTS)
          return {
            kind: "BLOCKED",
            reason: "workspace_unavailable",
            retryAfterSeconds: 20,
          };
        return {
          kind: "FAILED",
          failureClass: "workspace_unavailable",
          error:
            "Die Arbeitsumgebung für das Repository ließ sich nicht starten. Bitte die Aufgabe gleich noch einmal starten.",
          retryable: false,
        };
      }
      return {
        kind: "COMPLETE",
        output: { workspace: "FAILED", reason: reason.slice(0, 300) },
      };
    }
  }

  /**
   * With a workspace, the loop gets the repository as tools and delivery
   * behind approval. Without one, it answers the way it always could.
   */
  protected async answerStage(context: ArmStageContext): Promise<StageOutcome> {
    const session = await this.reopen(context);
    if (!session) return super.answerStage(context);
    const record = session.record;
    const identity = {
      userId: context.identity.userId,
      organizationId: context.identity.organizationId,
      workspaceId: context.identity.workspaceId,
    };
    const { workspaceTools } = await import("../coding/tools");
    const { deliveryTool } = await import("../coding/delivery");
    const { computerTools } = await import("../computer/tools");
    const github = await import("../connectors/github");
    const { buildToolbox } = await import("../agent/toolbox");
    const persistReproduction = (artifact: ReproductionArtifact) => {
      context.state.reproductionArtifacts = mergeReproductionArtifacts(
        readState<ReproductionArtifact[]>(context, "reproductionArtifacts", []),
        artifact,
      );
    };
    const { codingGrantFromRunInput } = await import("../product/coding-grant");
    const runInput = await context.runtime.repository
      .getRunInput(context.work.runId)
      .catch(() => null);
    const grant = codingGrantFromRunInput(runInput);
    const cloud = await cloudAgentOf(context, runInput);
    await cloud?.ready(session);
    const cloudTools = (await cloud?.tools()) ?? [];
    const toolbox = await buildToolbox(context, {
      armId: this.id,
      extensions: [
        () => [
          ...cloudTools,
          ...workspaceTools(
            async () => session.workspace,
            () => session.commands,
            () => {
              void session.refresh().catch(() => undefined);
            },
            {
              worldModel: () => session.worldModel(),
              onReproduction: persistReproduction,
              task: grant
                ? { repository: grant.repository, branch: grant.branch }
                : null,
            },
          ),
          deliveryTool({
            workspace: async () => session.workspace,
            repository: () =>
              record.repository
                ? github.parseGithubRepository(record.repository)
                : null,
            baseBranch: () => cloud?.baseBranch ?? record.branch ?? "main",
            writeCredential: async () => {
              const { codingGrantFromRunInput } =
                await import("../product/coding-grant");
              const input = await context.runtime.repository
                .getRunInput(context.work.runId)
                .catch(() => null);
              if (!codingGrantFromRunInput(input)) return null;
              return github.githubCredential(identity, "repo:write");
            },
            openPullRequest: github.openPullRequest,
            onDelivered: (delivery) => {
              context.state.delivery = delivery;
            },
          }),
          ...computerTools(() => session.workspace.handle, {
            onScreenshots: async (url, collection) => {
              const { persistScreenshots } =
                await import("../computer/screenshots");
              return persistScreenshots({
                url,
                collection,
                producedBy: `${this.id}.computer_inspect`,
                stageId: context.work.stageId,
                write: (shot) =>
                  context.runtime.repository.createArtifact({
                    organizationId: context.identity.organizationId,
                    workspaceId: context.identity.workspaceId,
                    sessionId: context.work.sessionId,
                    runId: context.work.runId,
                    ...shot,
                  }),
              });
            },
          }),
        ],
      ],
    });
    try {
      // The agent engine, where it is on for this person (engine/flag.ts);
      // a run it cannot take continues on the loop below.
      // A task without a repository needs the loop: its rules and its web
      // research are not the engine's.
      const { codeEngineAnswer } = await import("../engine/coding-engine");
      const engine = cloud?.computer
        ? null
        : await codeEngineAnswer({
            context,
            armId: this.id,
            role: this.modelRole(),
            session,
            toolbox,
            grant,
          });
      if (engine) return engine;
      const { AUTONOMOUS_RULES, finishLoopWork, runsAutonomously } =
        await import("../coding/deliver-run");
      const repair = repairTask(readSelfCheck(context.state.selfCheck));
      return await this.loopAnswer(context, toolbox, {
        directives: [
          ...(cloud?.directives() ?? []),
          ...((await runsAutonomously(context))
            ? [
                ...(repair ? [repair] : []),
                AUTONOMOUS_RULES,
                ...(grant
                  ? [
                      "Danach öffnet Osirus selbst den Pull Request: Rufe git.deliver nicht auf.",
                    ]
                  : []),
              ]
            : []),
        ],
        finish: async (work) => {
          if (!work.unfinished && (await cloud?.forgot(session, work.answer)))
            return {
              kind: "repair",
              output: "Eine genannte Datei liegt nicht im aktuellen Ordner.",
            };
          return finishLoopWork({
            ...work,
            context,
            armId: this.id,
            session,
            toolbox,
            delivers: Boolean(grant),
          });
        },
      });
    } finally {
      await toolbox.dispose();
      await session.refresh().catch(() => undefined);
      context.state.workspaceDiff = (record.diff ?? "").slice(0, 20_000);
    }
  }

  protected async runChecksStage(
    context: ArmStageContext,
  ): Promise<StageOutcome> {
    const session = await this.reopen(context);
    if (!session) return this.checkCodeStage(context);
    let runs: Awaited<ReturnType<typeof session.runChecks>>;
    try {
      // Keyed by this stage: a slice that ends mid-way hands the stage back,
      // and the next one reuses the phases that finished and waits for the
      // one still running in the workspace (a large repository's checks
      // take longer than a slice). What the self-check found on these same
      // files stands: the work was delivered since, not changed.
      const checked = readSelfCheck(context.state.selfCheck);
      const known =
        checked?.runs.length &&
        checked.files !== null &&
        checked.files === (await session.workspace.filesId());
      runs = known
        ? checked.runs
        : await session.runChecks(
            context.signal,
            `checks:${context.work.stageId}`,
          );
    } catch (error) {
      if (!sliceDeadlineAbort(context.signal)) throw error;
      return { kind: "PROGRESS", output: { checks: "running" }, resume: {} };
    }
    context.state.checkRuns = runs;
    context.state.workspaceDiff = (session.record.diff ?? "").slice(0, 20_000);
    // A Foundry trial carries its own judge: test files restored over
    // whatever the agent left, then run. Product runs never have one.
    const hidden = hiddenChecksOf(context.work.stageInput);
    if (hidden) {
      try {
        for (const file of hidden.files)
          await session.workspace.write(file.path, file.content);
        const [cmd, ...args] = hidden.command;
        const record = await session.workspace.exec(cmd!, args, {
          record: false,
          timeoutMs: 120_000,
          signal: context.signal,
        });
        context.state.hiddenCheck = {
          exitCode: record.exitCode,
          output: `${record.stdout}\n${record.stderr}`.slice(-2_000),
        };
      } catch (error) {
        context.state.hiddenCheck = {
          exitCode: null,
          output: error instanceof Error ? error.message : String(error),
        };
      }
    }
    const find = (phase: string) => runs.find((run) => run.phase === phase);
    const evidence = (run: (typeof runs)[number] | undefined) =>
      run
        ? {
            command: run.command,
            exitCode: run.exitCode,
            stdout: run.stdout,
            stderr: run.stderr,
            durationMs: run.durationMs,
          }
        : null;
    // A phase that did not run because an earlier one failed is the earlier
    // failure's evidence: a typecheck error means the build is not green.
    const firstFailure = runs.find((run) => run.exitCode !== 0);
    context.state.testResult = evidence(find("test")) ?? evidence(firstFailure);
    context.state.buildResult =
      evidence(find("build")) ??
      evidence(find("typecheck")) ??
      evidence(firstFailure);
    await context.runtime.activity(
      firstFailure ? "workspace.checks_failed" : "workspace.checks_passed",
      runs.length === 0
        ? session.record.repository
          ? "Das Repository hat keine Prüfungen hinterlegt"
          : "Keine Prüfungen hinterlegt"
        : firstFailure
          ? `${checkPhaseLabel(firstFailure.phase)} fehlgeschlagen`
          : `${runs.map((run) => checkPhaseLabel(run.phase)).join(", ")} bestanden`,
      {
        runs: runs.map((run) => ({
          phase: run.phase,
          command: run.command,
          exitCode: run.exitCode,
        })),
      },
      "user",
    );
    return {
      kind: "COMPLETE",
      output: {
        runs: runs.map((run) => ({
          phase: run.phase,
          command: run.command,
          exitCode: run.exitCode,
          failureClass: run.analysis?.failureClass ?? null,
        })),
        ...(context.state.hiddenCheck
          ? { hiddenCheck: context.state.hiddenCheck }
          : {}),
      },
    };
  }

  protected async finalizeWorkspaceStage(
    context: ArmStageContext,
  ): Promise<StageOutcome> {
    const session = await this.reopen(context);
    const cloud = await cloudAgentOf(
      context,
      await context.runtime.repository
        .getRunInput(context.work.runId)
        .catch(() => null),
    );
    if (!session) {
      // Its files can then only come from release.ts, after the run's end.
      if (cloud)
        console.warn(
          JSON.stringify({
            event: "cloud_agent.no_workspace",
            runId: context.work.runId,
            status:
              readState<WorkspaceState | null>(context, "workspace", null)
                ?.status ?? "none",
          }),
        );
      return { kind: "COMPLETE", output: { workspace: "none" } };
    }
    await cloud?.keep(session);
    await session.finalize();
    const state = readState<WorkspaceState | null>(context, "workspace", null);
    if (state && state.status === "ready")
      context.state.workspace = { ...state, status: "stopped" };
    return {
      kind: "COMPLETE",
      output: {
        workspace: "stopped",
        diffBytes: session.record.diff?.length ?? 0,
        commands: session.record.commandLog.length,
      },
    };
  }

  /**
   * Fallback when there is no workspace: syntax-check the code blocks the
   * answer contains. With no sandbox every result carries a null exit code,
   * which the verification engine reads as inconclusive -- so the verdict is
   * "unverified", never "verified".
   */
  protected async checkCodeStage(
    context: ArmStageContext,
  ): Promise<StageOutcome> {
    const answer = (context.state.answer as string | undefined) ?? "";
    const files = extractFiles(answer).filter((file) =>
      Boolean(syntaxCheckFor(file.path)),
    );

    const { unavailableResult, isSafeRelativePath } =
      await import("../sandbox");
    // The path came out of model output, which the objective influences. A
    // file naming ../../etc/cron.d/anything is dropped rather than written,
    // even though the sandbox that would receive it is ephemeral.
    const safe = files.filter((file) => isSafeRelativePath(file.path));
    const refused = files.length - safe.length;
    const driver = await sandboxDriver(context);
    const availability = driver.availability();

    if (!availability.configured) {
      await context.runtime.activity(
        "sandbox.not_configured",
        "Erzeugter Code wurde nicht ausgeführt",
        { reason: availability.reason },
      );
      const result = unavailableResult("syntax check", availability.reason);
      context.state.buildResult = result;
      context.state.testResult = result;
      return {
        kind: "COMPLETE",
        output: {
          sandbox: "NOT_CONFIGURED",
          reason: availability.reason,
          candidateFiles: files.length,
        },
      };
    }

    if (safe.length === 0) {
      const result = unavailableResult(
        "syntax check",
        refused > 0
          ? `Every candidate file named a path outside the working directory (${refused} refused).`
          : "No file in the answer is in a language this run can check.",
      );
      context.state.buildResult = result;
      context.state.testResult = result;
      return {
        kind: "COMPLETE",
        output: { sandbox: availability.driver, checkedFiles: 0 },
      };
    }

    const sandbox = await driver.create({
      timeoutMs: 120_000,
      signal: context.signal,
    });
    try {
      await sandbox.writeFiles(
        safe.map((file) => ({ path: file.path, content: file.content })),
      );
      const failures: CommandEvidence[] = [];
      let last: CommandEvidence | null = null;
      for (const file of safe) {
        const check = syntaxCheckFor(file.path);
        if (!check) continue;
        const [cmd, args] = check;
        const result = await sandbox.runCommand({
          cmd,
          args,
          timeoutMs: 30_000,
          signal: context.signal,
        });
        last = result;
        if (result.exitCode !== 0) failures.push(result);
      }
      context.state.buildResult = failures[0] ?? last;
      await context.runtime.activity(
        failures.length > 0 ? "sandbox.check_failed" : "sandbox.check_passed",
        failures.length > 0
          ? `${counted(failures.length, "erzeugte Datei", "erzeugte Dateien")} mit Syntaxfehlern`
          : `${counted(safe.length, "erzeugte Datei", "erzeugte Dateien")} ohne Syntaxfehler`,
        { driver: availability.driver, checked: safe.length, refused },
      );
      return {
        kind: "COMPLETE",
        output: {
          sandbox: availability.driver,
          checkedFiles: safe.length,
          refusedPaths: refused,
          failed: failures.length,
        },
      };
    } finally {
      await sandbox.stop();
    }
  }

  protected skillAffinity(): string[] {
    return ["engineering", "code", "testing", "debugging"];
  }

  // The routing input is accepted so subclasses can shape directives by it.
  protected answerDirectives(input?: RoutingInput): string[] {
    void input;
    return [
      "When workspace.* tools are available, work in the repository: inspect with workspace.tree, workspace.search, workspace.read and workspace.navigate before editing.",
      "Use workspace.navigate for find_definition, find_references, symbol_search, import_graph, test_mapping and route_mapping instead of reading whole directories.",
      "Form a hypothesis, make the smallest edit that tests it (prefer workspace.replace over rewriting a file), then run the relevant discovered command with workspace.run.",
      "For bug fixes: reproduce the failure first (workspace.run on the test command, then workspace.reproduce to record expected vs actual) before the first edit.",
      "When a command fails, read its analysis, repair, and run it again. An environment, network or permission failure is not a code defect: report it instead of editing code.",
      "Never state that tests or builds pass unless a workspace.run result in your observations shows exit code 0 for them.",
      "Use VERIFY after a successful test run to attach evidence to your hypothesis before FINISH.",
      "Use git.deliver only when the objective asks for a pull request or a push.",
      "Without workspace tools: produce the code in fenced blocks tagged with the language, name the file path immediately above each block, and state that nothing was executed.",
      "The final answer lists the files changed, the commands run with their exit codes, and anything left unverified.",
    ];
  }

  protected checksFor(context: ArmStageContext, answer: string) {
    const blocks = extractCodeBlocks(answer);
    const testResult = context.state.testResult as CommandEvidence | undefined;
    const buildResult = context.state.buildResult as
      CommandEvidence | undefined;
    const diff = readState<string>(context, "workspaceDiff", "");
    const reproductionArtifacts = readState<ReproductionArtifact[]>(
      context,
      "reproductionArtifacts",
      [],
    );
    const policy = policyOfStage(context.work.stageInput);
    const workspaceState = readState<WorkspaceState | null>(
      context,
      "workspace",
      null,
    );
    const reproductionGate = evaluateReproductionGate({
      objective: context.work.objective,
      requireReproduction: policy.genome.coding?.reproduceFirst ?? false,
      workspaceAvailable:
        workspaceState?.status === "ready" ||
        workspaceState?.status === "stopped",
      artifacts: reproductionArtifacts,
    });
    const checkRuns = readState<
      Array<{ phase: string; command: string; exitCode: number | null }>
    >(context, "checkRuns", []);
    // The build is required where the repository has one. A project whose
    // own commands -- found when its workspace opened, before any edit --
    // include no build or typecheck has nothing to build, and its tests are
    // the evidence (BuildingArm decides the same). Production 2026-12-07:
    // the demo project's fix, tests green, came out "unverified" for a build
    // that does not exist. Without a workspace nothing is known, and the
    // build stays required.
    const buildRequired =
      !workspaceState ||
      !("commands" in workspaceState) ||
      workspaceState.commands.some(
        (command) => command.phase === "build" || command.phase === "typecheck",
      );

    return [
      structureCheck({
        id: "code-present",
        required: true,
        requiredFields: ["answer"],
        minLength: 20,
      }),
      {
        id: "reproduction-before-patch",
        type: "STRUCTURE" as const,
        required: true,
        run: () =>
          reproductionGate.ok
            ? {
                status: "passed" as const,
                detail: reproductionGate.detail,
                evidence: { count: reproductionArtifacts.length },
              }
            : {
                status: "failed" as const,
                detail: reproductionGate.detail,
              },
      },
      {
        id: "change-evidence",
        type: "STRUCTURE" as const,
        required: true,
        run: () =>
          diff.trim().length > 0
            ? {
                status: "passed" as const,
                detail: "The workspace holds a real change.",
                evidence: { diffBytes: diff.length },
              }
            : blocks.length > 0
              ? {
                  status: "passed" as const,
                  detail: `Answer contains ${blocks.length} fenced code block(s).`,
                  evidence: {
                    languages: blocks.map((block) => block.language),
                  },
                }
              : {
                  status: "failed" as const,
                  detail:
                    "No change in the workspace and no code in the answer.",
                },
      },
      {
        id: "claims-match-evidence",
        type: "SECURITY" as const,
        required: true,
        run: () => {
          const problems: string[] = [];
          if (
            CLAIMS_TESTS_PASS.test(answer) &&
            !/\b(not|never|didn'?t|did not|couldn'?t|could not|unable)\b[^.]{0,40}\btests?\b/i.test(
              answer,
            ) &&
            testResult?.exitCode !== 0
          )
            problems.push(
              "the answer says tests pass, but no test run exited 0",
            );
          if (CLAIMS_BUILD_PASS.test(answer) && buildResult?.exitCode !== 0)
            problems.push(
              "the answer says the build passes, but no build exited 0",
            );
          return problems.length === 0
            ? {
                status: "passed" as const,
                detail:
                  "The answer claims nothing the command log contradicts.",
              }
            : {
                status: "failed" as const,
                detail: `False completion: ${problems.join("; ")}.`,
              };
        },
      },
      {
        id: "static-checks",
        type: "BUILD" as const,
        required: false,
        run: () => {
          const staticRuns = checkRuns.filter((run) =>
            ["format", "lint", "typecheck"].includes(run.phase),
          );
          if (staticRuns.length === 0)
            return {
              status: "inconclusive" as const,
              detail: "No format, lint or typecheck command ran.",
            };
          const failed = staticRuns.filter((run) => run.exitCode !== 0);
          return failed.length === 0
            ? {
                status: "passed" as const,
                detail: staticRuns
                  .map((run) => `${run.phase} exit 0`)
                  .join(", "),
                evidence: { runs: staticRuns },
              }
            : {
                status: "failed" as const,
                detail: failed
                  .map((run) => `${run.phase} exit ${run.exitCode}`)
                  .join(", "),
                evidence: { runs: staticRuns },
              };
        },
      },
      {
        id: "json-blocks-parse",
        type: "STRUCTURE" as const,
        required: false,
        run: () => {
          const jsonBlocks = blocks.filter(
            (block) => block.language.toLowerCase() === "json",
          );
          if (jsonBlocks.length === 0) {
            return {
              status: "inconclusive" as const,
              detail: "No JSON blocks to parse.",
            };
          }
          const broken: string[] = [];
          for (const [index, block] of jsonBlocks.entries()) {
            try {
              JSON.parse(block.code);
            } catch (error) {
              broken.push(
                `block ${index + 1}: ${
                  error instanceof Error ? error.message : "parse error"
                }`,
              );
            }
          }
          return broken.length === 0
            ? {
                status: "passed" as const,
                detail: `${jsonBlocks.length} JSON block(s) parse.`,
                evidence: { blocks: jsonBlocks.length },
              }
            : {
                status: "failed" as const,
                detail: `Malformed JSON: ${broken.join("; ")}.`,
                evidence: { broken },
              };
        },
      },
      commandCheck({
        id: "tests",
        type: "TEST",
        required: true,
        result: testResult ?? null,
      }),
      commandCheck({
        id: "build",
        type: "BUILD",
        required: buildRequired,
        result: buildResult ?? null,
      }),
      secretLeakCheck(),
    ];
  }
}

/** The repository map as one context line; "full" adds the file list. */
export function renderRepositoryContext(
  map: RepositoryMap,
  mode: "summary" | "full",
) {
  const parts = [
    `languages: ${map.languages.map((entry) => `${entry.language} (${entry.files})`).join(", ") || "unknown"}`,
    map.packageManager ? `package manager: ${map.packageManager}` : null,
    map.frameworks.length ? `frameworks: ${map.frameworks.join(", ")}` : null,
    Object.keys(map.scripts).length
      ? `scripts: ${Object.entries(map.scripts)
          .slice(0, 12)
          .map(([name, command]) => `${name}=${command}`)
          .join("; ")}`
      : null,
    map.testDirs.length ? `test dirs: ${map.testDirs.join(", ")}` : null,
    map.entryPoints.length
      ? `entry points: ${map.entryPoints.join(", ")}`
      : null,
    `files: ${map.fileCount}${map.truncated ? "+" : ""}`,
    mode === "full" && map.files?.length
      ? `tree: ${map.files.slice(0, 200).join(" ")}`
      : null,
  ].filter(Boolean);
  return `[repository] ${parts.join(" | ")}`.slice(0, 8_000);
}

/** Hidden checks stamped into a Foundry trial's stages, if any. */
export function hiddenChecksOf(input: Record<string, unknown> | undefined) {
  const raw = input?.hiddenChecks as
    { files?: unknown; command?: unknown } | undefined;
  if (!raw || !Array.isArray(raw.files) || !Array.isArray(raw.command))
    return null;
  const files = raw.files.filter(
    (file): file is { path: string; content: string } =>
      !!file &&
      typeof (file as { path?: unknown }).path === "string" &&
      typeof (file as { content?: unknown }).content === "string" &&
      /^[A-Za-z0-9._/-]{1,200}$/.test((file as { path: string }).path) &&
      !(file as { path: string }).path.includes(".."),
  );
  const command = raw.command.filter(
    (part): part is string => typeof part === "string",
  );
  // Anything other than node --test is dropped. A fetched order must not
  // be able to name bash, curl, or a path into /proc.
  if (!files.length || !allowedHiddenTestCommand(command)) return null;
  return { files, command };
}

/**
 * Seed files a Foundry trial's workspace starts from, stamped into the stage
 * input at planning because a durable run has no in-memory fixture store.
 */
export function fixtureOf(input: Record<string, unknown> | undefined) {
  const files = input?.fixture;
  if (!Array.isArray(files)) return undefined;
  const valid = files.filter(
    (file): file is { path: string; content: string } =>
      !!file &&
      typeof (file as { path?: unknown }).path === "string" &&
      typeof (file as { content?: unknown }).content === "string" &&
      /^[A-Za-z0-9._/-]{1,200}$/.test((file as { path: string }).path) &&
      !(file as { path: string }).path.includes(".."),
  );
  return valid.length ? valid : undefined;
}
