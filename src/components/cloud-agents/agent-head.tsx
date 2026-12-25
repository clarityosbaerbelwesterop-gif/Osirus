"use client";

import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Code2,
  GitPullRequest,
  Pencil,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useState } from "react";
import {
  CLOUD_AGENT_STATUS,
  isOver,
  type CloudAgentDetail,
} from "@/lib/cloud-agents/types";
import { pullRequestLabel } from "@/lib/cloud-agents/words";
import { Badge } from "../ui/badge";
import { Button, ButtonLink } from "../ui/button";
import { IconButton } from "../ui/icon-button";
import { AgentFacts } from "./agent-parts";

function Title({
  title,
  onRename,
}: {
  title: string;
  onRename: (title: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  if (draft === null)
    return (
      <div className="ca-title">
        <h1 className="page-title wrap-anywhere">{title}</h1>
        <IconButton
          size="sm"
          label="Umbenennen"
          icon={Pencil}
          onClick={() => setDraft(title)}
        />
      </div>
    );
  return (
    <form
      className="ca-title"
      aria-label="Umbenennen"
      onSubmit={async (event) => {
        event.preventDefault();
        const name = draft.trim();
        if (!name || saving) return;
        setSaving(true);
        const done = name === title || (await onRename(name));
        setSaving(false);
        if (done) setDraft(null);
      }}
    >
      <h1 className="sr-only">{title}</h1>
      <input
        className="input"
        aria-label="Name"
        autoFocus
        maxLength={200}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setDraft(null);
        }}
      />
      <Button
        type="submit"
        size="sm"
        variant="primary"
        disabled={!draft.trim() || saving}
      >
        Speichern
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
        Abbrechen
      </Button>
    </form>
  );
}

/** Which agent this is, how it stands, and what the person can do with it. */
export function AgentHead({
  agent,
  onRename,
  onArchive,
}: {
  /** With its status as the page knows it now. */
  agent: CloudAgentDetail;
  onRename: (title: string) => Promise<boolean>;
  onArchive: () => void;
}) {
  const state = CLOUD_AGENT_STATUS[agent.status];
  return (
    <header className="ca-head">
      <Link href={"/app/cloud" as Route} className="ca-back">
        <ArrowLeft size={14} aria-hidden="true" />
        Alle Cloud Agents
      </Link>
      <Title title={agent.title} onRename={onRename} />
      <div className="ca-head-facts">
        <Badge tone={state.tone}>{state.label}</Badge>
        {agent.demo ? <Badge outline>Demo</Badge> : null}
        {agent.archived ? <Badge outline>Im Archiv</Badge> : null}
        <AgentFacts agent={agent} />
      </div>
      <div className="row row-wrap">
        {agent.pullRequest ? (
          <a
            className="btn btn-primary btn-sm"
            href={agent.pullRequest}
            target="_blank"
            rel="noreferrer"
          >
            <GitPullRequest size={14} aria-hidden="true" />
            {pullRequestLabel(agent.pullRequest)} ansehen
          </a>
        ) : null}
        {agent.kind === "code" && agent.sessionId ? (
          <ButtonLink
            size="sm"
            icon={Code2}
            href={`/app/coding?session=${agent.sessionId}` as Route}
          >
            In Code öffnen
          </ButtonLink>
        ) : null}
        {isOver(agent.status) ? (
          <Button
            size="sm"
            icon={agent.archived ? ArchiveRestore : Archive}
            onClick={onArchive}
          >
            {agent.archived ? "Zurückholen" : "Archivieren"}
          </Button>
        ) : null}
      </div>
    </header>
  );
}
