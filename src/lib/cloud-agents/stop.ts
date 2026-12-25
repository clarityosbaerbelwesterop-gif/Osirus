import "server-only";
import type { ProductIdentity } from "@/lib/auth/bootstrap";
import { settleCancellation } from "@/lib/coding/report-run";
import { abortLocalRun } from "@/lib/runtime/cancellation";
import { RuntimeRepository } from "@/lib/runtime/repository";
import { settleCloudAgentRun } from "./settle";
import { loadCloudAgent } from "./store";
import { isOver } from "./types";

/**
 * Stop what the agent is doing, as the stop button of Code does. `work` is
 * for after the response: what it made so far is copied before its computer
 * is deleted, so the person can go on from there.
 */
export async function stopCloudAgent(
  identity: ProductIdentity,
  cloudAgentId: string,
): Promise<
  | { outcome: "missing" }
  | { outcome: "over" }
  | { outcome: "stopped" | "stopping"; work: () => Promise<void> }
> {
  const agent = await loadCloudAgent(identity, cloudAgentId);
  if (!agent) return { outcome: "missing" };
  const { runId } = agent;
  if (!runId || isOver(agent.status)) return { outcome: "over" };
  const repository = new RuntimeRepository(identity.userId);
  const run = await repository.requestCancellation(runId);
  if (!run) return { outcome: "missing" };
  abortLocalRun(runId);
  // A worker that holds the run closes it itself; without one it is closed
  // here.
  const settled =
    run.status === "cancelled" ||
    (run.status === "cancelling" &&
      (await settleCancellation(repository, runId)));
  if (!settled && run.status !== "cancelling") return { outcome: "over" };
  return {
    outcome: settled ? "stopped" : "stopping",
    work: async () => {
      if (!settled) return;
      const { releaseRunWorkspace } = await import("@/lib/coding/release");
      await releaseRunWorkspace(runId);
      await settleCloudAgentRun(identity, runId).catch(() => false);
    },
  };
}
