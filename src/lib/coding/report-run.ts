import "server-only";
import { codingGrantFromRunInput } from "../product/coding-grant";
import type { RuntimeRepository } from "../runtime/repository";
import { failureMessage } from "../ui/labels";
import { failureCause } from "../ui/run-view";
import { isComputerRun } from "./computer-project";
import { DbWorkspaceStore } from "./db-store";
import { changedFiles, readDelivery } from "./deliver-run";
import { codingPermissionFromInput } from "./intent";
import { runReport, type RunFacts } from "./run-report";
import { readSelfCheck } from "./self-check";

type Ending = {
  outcome: RunFacts["outcome"];
  /** The run's own error, when it is not the failed stage's. */
  errorCode?: string;
  errorMessage?: string;
};

/**
 * Write the final report of an autonomous Code run into its conversation,
 * once, from what the run recorded. Before the run's status says it is
 * over: whoever watches it reads its last messages then. Best effort -- a
 * report that cannot be written never keeps a run from ending.
 */
export async function reportRun(
  repository: RuntimeRepository,
  runId: string,
  ending: Ending,
) {
  try {
    const input = await repository.getRunInput(runId);
    if (codingPermissionFromInput(input) !== "autonomous") return;
    // A general task ends with the agent's own report. What a repository's
    // checks said is nothing to its reader; why it did not end is.
    if (ending.outcome === "completed" && isComputerRun(input)) return;
    const run = await repository.getRun(runId);
    if (!run || (await repository.hasRunReport(runId))) return;
    const [checkpoint, workspace] = await Promise.all([
      repository.loadLatestCheckpoint(runId),
      new DbWorkspaceStore(run.requested_by).load(runId),
    ]);
    const state = (checkpoint?.state ?? {}) as Record<string, unknown>;
    let failure: string | null = null;
    if (ending.outcome === "failed") {
      const snapshot = await repository.getSnapshot(runId);
      const failedStage = snapshot.stages.find(
        (stage) => stage.status === "failed",
      );
      failure = failureMessage(
        ...failureCause(
          {
            ...snapshot,
            run: {
              ...snapshot.run,
              errorCode: ending.errorCode ?? null,
              errorMessage: ending.errorMessage ?? null,
            },
          },
          typeof failedStage?.id === "string" ? failedStage.id : undefined,
        ),
      );
    }
    const text = runReport({
      outcome: ending.outcome,
      failure,
      files: changedFiles(workspace?.diff ?? ""),
      checks: Array.isArray(state.checkRuns)
        ? (state.checkRuns as RunFacts["checks"])
        : [],
      selfCheck: readSelfCheck(state.selfCheck),
      delivery: readDelivery(state.delivery),
      deliveryProblem:
        typeof state.deliveryProblem === "string"
          ? state.deliveryProblem
          : null,
      unfinished: state.unfinished === true,
      delivers: Boolean(codingGrantFromRunInput(input)),
    });
    if (!text) return;
    await repository.createMessage({
      organizationId: run.organization_id,
      workspaceId: run.workspace_id,
      sessionId: run.session_id,
      runId,
      role: "assistant",
      content: text,
      metadata: { runReport: true, outcome: ending.outcome },
    });
  } catch {
    // The run ends without it.
  }
}

/**
 * Close a cancelled run nobody works on any more, with its report. True
 * only when this call closed it.
 */
export async function settleCancellation(
  repository: RuntimeRepository,
  runId: string,
) {
  const settled = await repository.settleCancellationWithoutWorker(runId);
  if (settled) await reportRun(repository, runId, { outcome: "cancelled" });
  return settled;
}
