import "server-only";
import { queryAs, querySystem } from "../db/client";
import type { SandboxDriver } from "../sandbox/driver";

// Production 2026-12-07 17:55: every Code run failed at "Open the coding
// workspace" with Vercel Sandbox HTTP 402, "Hobby plan usage limit exceeded
// for Snapshots Storage". A Code workspace is a persistent sandbox, so that
// a run can span many background slices, and Vercel keeps its filesystem as
// an ~850 MB snapshot whenever it stops or times out -- for seven days.
// Nothing deleted a workspace once its run was over: 19 snapshots of
// finished runs (16 GB) filled the storage, 12 of them from accounts that
// were already deleted. A run that is over has no use for its workspace --
// its diff, files and commands are kept in osirus.coding_workspaces -- so
// the sandbox goes, its snapshots with it.

type WorkspaceRow = { handle: string; driver: string };
type SettledRow = WorkspaceRow & { run_id: string };

const SETTLED = ["completed", "failed", "cancelled"];

async function removeAll(rows: WorkspaceRow[], driver: SandboxDriver) {
  const removed: string[] = [];
  for (const row of rows) {
    if (row.driver !== driver.id || !driver.remove) continue;
    if (await driver.remove(row.handle).catch(() => false))
      removed.push(row.handle);
  }
  return removed;
}

/**
 * Delete the workspaces of runs that are over (completed, failed,
 * cancelled) and record them as destroyed. With `runId`, that run's only:
 * the run that just settled. Without, the newest few of any run: the
 * scheduler's sweep, which also retries a delete that failed at settle time.
 * Newest first, because only a workspace from the last seven days still
 * holds a snapshot (Vercel lets older ones expire): oldest first, the first
 * sweeps after #220 spent themselves on sandboxes long gone while the seven
 * snapshots that held 6 GB waited for days.
 */
export async function releaseSettledWorkspaces(input: {
  driver: SandboxDriver;
  runId?: string;
  limit?: number;
}) {
  if (!input.driver.remove) return [];
  const rows = await querySystem<SettledRow>(
    `select w.handle, w.driver, w.run_id
       from osirus.coding_workspaces w
       join osirus.runs r on r.id = w.run_id
      where w.status <> 'destroyed'
        and r.status = any($1::text[])
        and ($2::uuid is null or w.run_id = $2::uuid)
      order by w.created_at desc
      limit $3`,
    [SETTLED, input.runId ?? null, input.limit ?? 5],
  );
  // What a cloud agent left on its computer is copied first, if its run did
  // not come to that itself.
  const { keepBeforeRelease } = await import("../cloud-agents/run-work");
  for (const row of rows)
    await keepBeforeRelease(row, input.driver).catch(() => undefined);
  const removed = await removeAll(rows, input.driver);
  if (removed.length)
    await querySystem(
      `update osirus.coding_workspaces
          set status = 'destroyed', preview_url = null
        where handle = any($1::text[])`,
      [removed],
    );
  return removed;
}

/**
 * Every workspace in the organizations a person's account deletion removes
 * (Art. 17 GDPR), running ones too. Read while the rows exist: once they are
 * gone nothing would know these sandboxes, and their snapshots would outlive
 * the account by a week. Removed with `removeWorkspaces` once the account is
 * deleted -- not before, so a refused deletion leaves the work alone.
 */
export async function userWorkspaces(userId: string) {
  return queryAs<WorkspaceRow>(
    userId,
    `select w.handle, w.driver
       from osirus.coding_workspaces w
       join osirus.runs r on r.id = w.run_id
       join osirus.organizations o on o.id = r.organization_id
      where w.status <> 'destroyed'
        and o.created_by = $1::uuid`,
    [userId],
  );
}

/** Delete these workspaces at the provider; the names of those now gone. */
export async function removeWorkspaces(
  rows: WorkspaceRow[],
  driver: SandboxDriver,
) {
  return removeAll(rows, driver);
}

/** The workspace of the run that just settled. Best effort: the sweep retries. */
export async function releaseRunWorkspace(runId: string) {
  try {
    const { resolveSandbox } = await import("../sandbox");
    await releaseSettledWorkspaces({
      driver: await resolveSandbox(),
      runId,
    });
  } catch {
    // The scheduler's sweep deletes it on a later tick.
  }
}
