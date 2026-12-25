"use client";

import { Download, ExternalLink, FileText, GitPullRequest } from "lucide-react";
import dynamic from "next/dynamic";
import type { CloudAgentDetail } from "@/lib/cloud-agents/types";
import { fileSize, pullRequestLabel } from "@/lib/cloud-agents/words";

const AgentChanges = dynamic(() =>
  import("./agent-changes").then((module) => module.AgentChanges),
);

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("de-DE", {
    day: "numeric",
    month: "long",
    timeZone: "Europe/Berlin",
  });

/** What it left behind: the pull request, the changes, the files. */
export function AgentOutcome({ agent }: { agent: CloudAgentDetail }) {
  const href = (id: string) => `/api/cloud-agents/${agent.id}/files/${id}`;
  const patch = agent.files.find((file) => file.changes) ?? null;
  // A file changed in the repository is in the changes already.
  const files = patch ? [] : agent.files;
  const code = agent.kind === "code";
  if (!agent.pullRequest && !files.length && !patch && !code) return null;
  return (
    <section
      className="card card-pad ca-outcome"
      aria-labelledby="ca-outcome-title"
    >
      <h2 id="ca-outcome-title" className="section-title">
        Ergebnis
      </h2>
      {agent.pullRequest ? (
        <a
          className="ca-file"
          href={agent.pullRequest}
          target="_blank"
          rel="noreferrer"
        >
          <GitPullRequest size={16} aria-hidden="true" />
          <span className="ca-file-name">
            {pullRequestLabel(agent.pullRequest)}
          </span>
          <span className="subtle">auf GitHub</span>
          <ExternalLink size={14} aria-hidden="true" />
        </a>
      ) : null}
      {files.length ? (
        <ul className="ca-files" aria-label="Dateien">
          {files.map((file) => (
            <li key={file.id}>
              <a className="ca-file" href={href(file.id)} download>
                <FileText size={16} aria-hidden="true" />
                <span className="ca-file-name wrap-anywhere">{file.path}</span>
                <span className="subtle tabular">{fileSize(file.bytes)}</span>
                <Download size={14} aria-hidden="true" />
                <span className="sr-only">herunterladen</span>
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      {patch ? (
        <a className="ca-file" href={href(patch.id)} download>
          <FileText size={16} aria-hidden="true" />
          <span className="ca-file-name">Alle Änderungen als Patch</span>
          <span className="subtle tabular">{fileSize(patch.bytes)}</span>
          <Download size={14} aria-hidden="true" />
          <span className="sr-only">herunterladen</span>
        </a>
      ) : null}
      {code && agent.runId ? (
        <AgentChanges
          key={agent.runId}
          source={patch ? { patch: href(patch.id) } : { runId: agent.runId }}
        />
      ) : null}
      {agent.files.length && agent.filesUntil ? (
        <p className="ca-hint">
          Osirus bewahrt das bis {day(agent.filesUntil)} auf. Lade herunter, was
          du länger brauchst.
        </p>
      ) : null}
    </section>
  );
}
