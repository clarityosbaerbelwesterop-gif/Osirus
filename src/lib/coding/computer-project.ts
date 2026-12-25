// A computer of its own, without a repository (cloud agents, migration 049).
//
// A task that is no repository work -- evaluate a table, write a report,
// build a small tool -- runs like a Code task, in the same sandbox and with
// the same approvals, but starts in an empty folder. Like the demo project
// it has no GitHub: there is no grant to check, nothing is pushed and no pull
// request is opened. What the agent leaves in the folder is kept for the
// person (lib/cloud-agents/run-work.ts).

/** The repository value a run without a repository carries. */
export const COMPUTER_REPOSITORY = "osirus:computer";

/** Whether a stored run works on a computer of its own. */
export function isComputerRun(input: unknown): boolean {
  if (!input || typeof input !== "object") return false;
  const row = input as { surface?: unknown; coding?: unknown };
  return (
    row.surface === "coding" &&
    Boolean(row.coding) &&
    typeof row.coding === "object" &&
    (row.coding as { repository?: unknown }).repository === COMPUTER_REPOSITORY
  );
}
