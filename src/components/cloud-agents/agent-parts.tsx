"use client";

import { Code2, Monitor } from "lucide-react";
import { DEMO_REPOSITORY } from "@/lib/coding/demo-project";
import {
  CLOUD_AGENT_STATUS,
  isOver,
  type CloudAgentItem,
} from "@/lib/cloud-agents/types";
import {
  clock,
  placeLabel,
  pullRequestLabel,
  workedFor,
} from "@/lib/cloud-agents/words";
import { RelativeTime } from "../ui/relative-time";
import { useNow } from "./live";

// What the list and an agent's own page both show of it.

/** Its computer, with a light that says how it is; the word stands beside. */
export function AgentMark({
  agent: { kind, status },
}: {
  agent: Pick<CloudAgentItem, "kind" | "status">;
}) {
  const Icon = kind === "code" ? Code2 : Monitor;
  return (
    <span
      className="ca-mark"
      data-tone={CLOUD_AGENT_STATUS[status].tone}
      data-live={status === "working" || status === "starting" || undefined}
      aria-hidden="true"
    >
      <Icon size={18} />
    </span>
  );
}

function AgentTime({
  agent: { status, startedAt, endedAt },
}: {
  agent: Pick<CloudAgentItem, "status" | "startedAt" | "endedAt">;
}) {
  const now = useNow();
  const started = Date.parse(startedAt);
  if (!isOver(status))
    return now === null ? null : (
      <span className="tabular">{clock(now - started)}</span>
    );
  return (
    <>
      <RelativeTime value={endedAt ?? startedAt} />
      {endedAt ? (
        <span>Dauer {workedFor(Date.parse(endedAt) - started)}</span>
      ) : null}
    </>
  );
}

/** Where, on which branch, for whom and since when. */
export function AgentFacts({ agent }: { agent: CloudAgentItem }) {
  return (
    <div className="item-meta ca-facts">
      <span className="wrap-anywhere">{placeLabel(agent.repository)}</span>
      {agent.kind === "code" &&
      agent.branch &&
      agent.repository !== DEMO_REPOSITORY ? (
        <span className="wrap-anywhere">{agent.branch}</span>
      ) : null}
      {agent.startedBy.bot ? (
        <span>Gestartet von {agent.startedBy.name}</span>
      ) : null}
      {agent.pullRequest ? (
        <span>{pullRequestLabel(agent.pullRequest)}</span>
      ) : null}
      <AgentTime agent={agent} />
    </div>
  );
}
