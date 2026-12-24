"use client";

import { Archive, ArchiveRestore } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import {
  CLOUD_AGENT_STATUS,
  isOver,
  type CloudAgentItem,
} from "@/lib/cloud-agents/types";
import { statusLine } from "@/lib/cloud-agents/words";
import { Badge } from "../ui/badge";
import { IconButton } from "../ui/icon-button";
import { AgentFacts, AgentMark } from "./agent-parts";

/** A person's agents, each with what it does, wants or left. */
export function AgentList({
  agents,
  onArchive,
}: {
  agents: CloudAgentItem[];
  onArchive: (agent: CloudAgentItem) => void;
}) {
  return (
    <ul className="item-list" aria-label="Cloud Agents">
      {agents.map((agent) => {
        const state = CLOUD_AGENT_STATUS[agent.status];
        return (
          <li key={agent.id} className="item ca-row" data-status={agent.status}>
            <AgentMark agent={agent} />
            <div className="item-body">
              <Link
                href={`/app/cloud/${agent.id}` as Route}
                className="item-title ca-row-link truncate"
              >
                {agent.title}
              </Link>
              <p className="ca-row-line">{statusLine(agent)}</p>
              <AgentFacts agent={agent} />
            </div>
            <div className="item-side">
              {agent.demo ? <Badge outline>Demo</Badge> : null}
              <Badge tone={state.tone}>{state.label}</Badge>
              {isOver(agent.status) ? (
                <IconButton
                  size="sm"
                  label={
                    agent.archived
                      ? `${agent.title} zurückholen`
                      : `${agent.title} archivieren`
                  }
                  icon={agent.archived ? ArchiveRestore : Archive}
                  tooltip={false}
                  onClick={() => onArchive(agent)}
                />
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
