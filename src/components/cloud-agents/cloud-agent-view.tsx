"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CLOUD_AGENT_STATUS,
  cloudAgentStatus,
  isOver,
  type CloudAgentDetail,
} from "@/lib/cloud-agents/types";
import type { RunSnapshot } from "@/lib/runtime/types";
import { deriveRunView, TERMINAL } from "@/lib/ui/run-view";
import { MessageList } from "../chat/message-list";
import { TopBar } from "../shell/top-bar";
import { AgentHead } from "./agent-head";
import { AgentOutcome } from "./agent-outcome";
import { AgentReply, type NextRun } from "./agent-reply";
import { AgentRun } from "./agent-run";
import { ask, useStartKeys, type Answer } from "./ask";
import { usePolling } from "./live";

const WORKING_MS = 3_000;
/** Nothing happens until the person acts, here or on another page. */
const WAITING_MS = 10_000;
/** What a stopped agent made is copied off its computer after its end. */
const AFTERWARDS_MS = 4_000;
const LOOKS_AFTERWARDS = 3;

/**
 * One cloud agent: what it was asked, what it does right now, what it needs,
 * and what came of it. While it works the page follows its run.
 */
export function CloudAgentView({
  initial,
  initialRun,
}: {
  initial: CloudAgentDetail;
  initialRun: RunSnapshot | null;
}) {
  const [known, setKnown] = useState(initial);
  const [snapshot, setSnapshot] = useState(initialRun);
  const [afterwards, setAfterwards] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [trying, setTrying] = useState(false);
  const keys = useStartKeys();
  const work = useRef<HTMLDivElement>(null);

  // The run's word is newer than the agent's. A run that is over while the
  // agent starts is the one before.
  const run =
    snapshot &&
    snapshot.run.id === known.runId &&
    !(known.status === "starting" && TERMINAL.has(snapshot.run.status))
      ? snapshot
      : null;
  const view = run ? deriveRunView(run) : null;
  const status = view
    ? cloudAgentStatus({
        runStatus: view.status,
        paused: Boolean(run?.run.pausedAt),
        decided: !view.pendingApprovals.length,
      })
    : known.status;
  const agent: CloudAgentDetail = { ...known, status };
  const over = isOver(status);

  // Only the last question counts, whatever order the answers come in.
  const question = useRef(0);
  const { id, runId } = known;
  const look = useCallback(async () => {
    const mine = (question.current += 1);
    const late = () => mine !== question.current;
    let latest: RunSnapshot | null = null;
    if (runId && !over) {
      const answer = await ask<RunSnapshot>(`/api/runtime/${runId}`);
      if (late()) return true;
      if (!answer.ok) return false;
      latest = answer.body;
      if (!TERMINAL.has(latest.run.status)) {
        setSnapshot(latest);
        return true;
      }
    }
    // It ended, began again or is over: the agent has what came of it.
    const answer = await ask<{ agent: CloudAgentDetail }>(
      `/api/cloud-agents/${id}`,
    );
    if (late()) return true;
    if (!answer.ok) return false;
    if (latest) setSnapshot(latest);
    setKnown(answer.body.agent);
    setAfterwards((left) =>
      latest ? LOOKS_AFTERWARDS : Math.max(0, left - 1),
    );
    return true;
  }, [id, over, runId]);

  const behind = usePolling(
    look,
    !over
      ? status === "waiting" || status === "paused"
        ? WAITING_MS
        : WORKING_MS
      : afterwards || !isOver(known.status)
        ? AFTERWARDS_MS
        : null,
  );

  const toWork = () => work.current?.scrollIntoView({ block: "start" });
  // Who comes back to a long conversation wants its latest part.
  useEffect(() => {
    if (initial.messages.filter(({ role }) => role === "user").length > 1)
      toWork();
  }, [initial]);

  const followUp = async (next: NextRun): Promise<Answer<unknown>> => {
    const answer = await ask(`/api/cloud-agents/${id}/follow-up`, "POST", {
      requestId: keys.keyFor(next),
      ...next,
    });
    if (answer.ok || answer.status !== null) keys.answered();
    if (!answer.ok) return answer;
    await look();
    toWork();
    return answer;
  };

  const messages = known.messages.length
    ? known.messages
    : [{ id: "goal", role: "user" as const, content: known.goal }];

  const again = async () => {
    setTrying(true);
    setProblem(null);
    const last = messages.filter(({ role }) => role === "user").at(-1);
    const answer = await followUp({ text: last?.content ?? known.goal });
    setTrying(false);
    if (!answer.ok) setProblem(answer.message);
  };

  const change = async (what: { title: string } | { archived: boolean }) => {
    const answer = await ask(`/api/cloud-agents/${id}`, "PATCH", what);
    setProblem(answer.ok ? null : answer.message);
    if (answer.ok) setKnown((current) => ({ ...current, ...what }));
    return answer.ok;
  };

  return (
    <div className="chat-page">
      <div className="chat-column">
        <TopBar title="Osirus" titleAs="p" />
        <div className="chat-scroll">
          <div className="chat-content ca-agent">
            <AgentHead
              agent={agent}
              onRename={(title) => change({ title })}
              onArchive={() => void change({ archived: !agent.archived })}
            />
            {behind && !over ? (
              <p className="notice notice-warning" role="status">
                Gerade kommt nichts Neues an. Was hier steht, kann veraltet
                sein. Dein Cloud Agent arbeitet weiter.
              </p>
            ) : null}
            <MessageList
              messages={messages}
              runObjective={null}
              streamingId={null}
              runSlot={
                <div ref={work}>
                  <AgentRun
                    view={view}
                    over={over}
                    problem={known.problem}
                    onDecided={() => void look()}
                    onAgain={trying ? null : () => void again()}
                  />
                </div>
              }
            />
            {over ? <AgentOutcome agent={agent} /> : null}
            <p className="sr-only" role="status">
              {CLOUD_AGENT_STATUS[status].label}
            </p>
          </div>
        </div>
        <div className="code-dock">
          <AgentReply
            agent={agent}
            view={view}
            problem={problem}
            onProblem={setProblem}
            onFollowUp={followUp}
            onChanged={look}
          />
        </div>
      </div>
    </div>
  );
}
