"use client";

import type { Route } from "next";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import {
  CLOUD_AGENT_VIEWS,
  isOver,
  type CloudAgentItem,
  type CloudAgentList,
  type CloudAgentRoom,
  type CloudAgentView,
} from "@/lib/cloud-agents/types";
import { dayAndTime, news } from "@/lib/cloud-agents/words";
import { PageFrame } from "../shell/page-frame";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { AgentList } from "./agent-list";
import { ask } from "./ask";
import { usePolling } from "./live";
import { StartBox } from "./start-box";

/** How often the list is read again while an agent is at work. */
const EVERY_MS = 5_000;

const NOTHING: Record<CloudAgentView, string> = {
  all: "Alle deine Cloud Agents liegen im Archiv.",
  active: "Gerade arbeitet keiner.",
  done: "Noch ist keiner fertig.",
  archive: "Das Archiv ist leer.",
};

const PLANS = "/app/settings#plan-heading" as Route;

function DemoNote({ freeAt }: { freeAt: string | null }) {
  return (
    <div className="notice notice-info ca-demo">
      <Badge tone="accent">Demo</Badge>
      <div>
        <p>
          Im Free-Plan probierst du einen Cloud Agent pro Tag aus, mit
          kostenlosen Modellen und deinem freien Kontingent.
          {freeAt ? (
            <strong> Die nächste Demo gibt es ab {dayAndTime(freeAt)}.</strong>
          ) : null}
        </p>
        <p>
          Mit einem bezahlten Plan arbeiten mehrere gleichzeitig, mit allen
          Modellen und mit deinen eigenen Schlüsseln.{" "}
          <Link href={PLANS}>Pläne ansehen</Link>
        </p>
      </div>
    </div>
  );
}

function roomLine({ atWork, atOnce }: CloudAgentRoom) {
  return atWork
    ? `${atWork} von ${atOnce} ${atOnce === 1 ? "arbeitet" : "arbeiten"}`
    : atOnce === 1
      ? "Einer kann arbeiten"
      : `Bis zu ${atOnce} arbeiten gleichzeitig`;
}

export function CloudAgentsHome({
  view,
  initial,
}: {
  view: CloudAgentView;
  initial: CloudAgentList;
}) {
  const [shown, setShown] = useState({
    from: initial,
    list: initial,
    older: [] as CloudAgentItem[],
    more: initial.more,
  });
  // Another filter was opened: the server's list for it is the list now.
  if (shown.from !== initial)
    setShown({ from: initial, list: initial, older: [], more: initial.more });
  const [problem, setProblem] = useState<string | null>(null);
  const [heard, setHeard] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const { list, older, more } = shown;
  const { counts, room } = list;

  // Only the last question counts, whatever order the answers come in.
  const question = useRef(0);
  const refresh = useCallback(async () => {
    const mine = (question.current += 1);
    const answer = await ask<CloudAgentList>(`/api/cloud-agents?view=${view}`);
    if (mine !== question.current) return true;
    if (!answer.ok) return false;
    const next = answer.body;
    setShown((current) => {
      if (current.from !== initial) return current;
      return {
        ...current,
        list: next,
        more: current.older.length ? current.more : next.more,
      };
    });
    const said = news(list.agents, next.agents);
    if (said) setHeard(said);
    return true;
  }, [initial, list.agents, view]);

  const behind = usePolling(refresh, counts.active ? EVERY_MS : null);

  const showMore = async () => {
    const last = [...list.agents, ...older].filter(({ status }) =>
      isOver(status),
    );
    const before = last.at(-1)?.startedAt;
    if (!before || loadingMore) return;
    setLoadingMore(true);
    const answer = await ask<CloudAgentList>(
      `/api/cloud-agents?view=${view}&before=${encodeURIComponent(before)}`,
    );
    setLoadingMore(false);
    if (!answer.ok) return setProblem(answer.message);
    setProblem(null);
    setShown((current) =>
      current.from === initial
        ? {
            ...current,
            older: [...current.older, ...answer.body.agents],
            more: answer.body.more,
          }
        : current,
    );
  };

  const archive = async (agent: CloudAgentItem) => {
    const answer = await ask(`/api/cloud-agents/${agent.id}`, "PATCH", {
      archived: !agent.archived,
    });
    setProblem(answer.ok ? null : answer.message);
    if (!answer.ok) return;
    setShown((current) => ({
      ...current,
      older: current.older.filter(({ id }) => id !== agent.id),
    }));
    setHeard(
      `${agent.title} ${agent.archived ? "ist zurück aus dem Archiv" : "ist im Archiv"}`,
    );
    await refresh();
  };

  const first = new Set(list.agents.map(({ id }) => id));
  const agents = [...list.agents, ...older.filter(({ id }) => !first.has(id))];
  const none = counts.all + counts.archive === 0;

  return (
    <PageFrame
      title="Cloud Agents"
      lede="Gib ein Ziel ab und mach die Seite ruhig zu. Dein Cloud Agent arbeitet auf seinem eigenen Computer weiter und legt dir das Ergebnis hin."
      narrow
    >
      <div className="ca-page">
        {room.demo ? <DemoNote freeAt={room.demoFreeAt} /> : null}
        <StartBox examples={none} onStarted={() => void refresh()} />
        {none ? null : (
          <section className="ca-agents" aria-labelledby="ca-agents-title">
            <header className="ca-agents-head">
              <h2 id="ca-agents-title" className="section-title">
                Deine Cloud Agents
              </h2>
              <p className="subtle tabular">{roomLine(room)}</p>
            </header>
            <nav className="filter-tabs" aria-label="Cloud Agents filtern">
              {CLOUD_AGENT_VIEWS.map(({ id, label }) => (
                <Link
                  key={id}
                  href={
                    (id === "all"
                      ? "/app/cloud"
                      : `/app/cloud?view=${id}`) as Route
                  }
                  scroll={false}
                  aria-current={id === view ? "page" : undefined}
                >
                  {label}
                  {counts[id] ? (
                    <span className="count count-quiet">{counts[id]}</span>
                  ) : null}
                </Link>
              ))}
            </nav>
            {problem ? (
              <p className="notice notice-danger" role="alert">
                {problem}
              </p>
            ) : behind ? (
              <p className="notice notice-warning" role="status">
                Gerade kommt nichts Neues an. Was hier steht, kann veraltet
                sein.
              </p>
            ) : null}
            {agents.length ? (
              <AgentList
                agents={agents}
                onArchive={(agent) => void archive(agent)}
              />
            ) : (
              <EmptyState title={NOTHING[view]} />
            )}
            {more ? (
              <Button
                size="sm"
                className="ca-more"
                disabled={loadingMore}
                onClick={() => void showMore()}
              >
                {loadingMore ? "Lädt …" : "Ältere anzeigen"}
              </Button>
            ) : null}
          </section>
        )}
        <p className="sr-only" role="status">
          {heard}
        </p>
      </div>
    </PageFrame>
  );
}
