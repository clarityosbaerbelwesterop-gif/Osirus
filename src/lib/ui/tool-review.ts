import type { McpToolUse, McpToolView } from "../connectors/mcp-types";

// What a person may let a connected service's tools do, and what the page
// suggests before the first decision. A suggestion changes nothing: it
// counts once the person takes it over.

type Tool = Pick<
  McpToolView,
  "name" | "enabled" | "readsOnly" | "reviewedAt" | "flagged"
> & { serverSaysReads?: boolean };

/** Words in a tool's name that speak against "only reads". */
const ACTS = new Set(
  (
    "add append apply approve archive assign cancel clear close comment copy " +
    "create delete disable draft duplicate edit enable execute forward import " +
    "insert invite label mark merge modify move patch post publish put react " +
    "remove rename reply reset respond restore run save schedule send set " +
    "share start stop submit sync transition trash unlabel update upload " +
    "upsert write"
  ).split(" "),
);

const soundsLikeActing = (name: string) =>
  name
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .some((word) => ACTS.has(word));

/** What counts now. */
export const savedUse = (tool: Tool): McpToolUse =>
  !tool.enabled ? "off" : tool.readsOnly ? "reads" : "asks";

/** Nobody has decided about any of these tools yet. */
export const undecided = (tools: readonly Tool[]) =>
  tools.every((tool) => !tool.enabled && !tool.reviewedAt);

/**
 * What the page shows for a tool. Before the first decision: ask every time,
 * and "only reads" where a service from our own list says so and the name
 * does not say otherwise. Off for a description that tried to give orders,
 * and for a tool that arrived after the person had decided.
 */
export function shownUse(
  tool: Tool,
  { first, listed }: { first: boolean; listed: boolean },
): McpToolUse {
  if (!first) return savedUse(tool);
  if (tool.flagged) return "off";
  return listed && tool.serverSaysReads && !soundsLikeActing(tool.name)
    ? "reads"
    : "asks";
}
