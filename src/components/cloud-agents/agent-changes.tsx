"use client";

import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { changedFiles, type ChangedFile } from "@/lib/cloud-agents/changes";
import { counted } from "@/lib/ui/labels";

// What an agent changed in a repository. Read when the person opens it: a
// patch can be megabytes, and most who come back want the pull request.

const STATE: Record<ChangedFile["state"], string | null> = {
  new: "neu",
  gone: "gelöscht",
  moved: "umbenannt",
  changed: null,
};
const LINE: Record<string, string | undefined> = {
  add: "diff-add",
  remove: "diff-remove",
  hunk: "diff-hunk",
};

function FileChanges({ file, first }: { file: ChangedFile; first: boolean }) {
  const [open, setOpen] = useState(first);
  return (
    <details
      className="disclosure ca-change"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <ChevronRight size={14} aria-hidden="true" className="chevron" />
        <span className="mono wrap-anywhere">{file.path}</span>
        {STATE[file.state] ? (
          <span className="subtle">{STATE[file.state]}</span>
        ) : null}
        {file.added || file.removed ? (
          <span className="tabular ca-change-count">
            <span className="tone-success">+{file.added}</span>{" "}
            <span className="tone-danger">−{file.removed}</span>
          </span>
        ) : null}
      </summary>
      {!open ? null : file.lines.length ? (
        <pre
          className="code-view diff-view"
          tabIndex={0}
          role="group"
          aria-label={`Änderungen in ${file.path}`}
        >
          <code>
            {file.lines.map((line, index) => (
              <span key={index} className={LINE[line.kind]}>
                {line.text}
                {"\n"}
              </span>
            ))}
          </code>
        </pre>
      ) : (
        <p className="ca-hint">Für diese Datei gibt es keine Textansicht.</p>
      )}
      {open && file.more ? (
        <p className="ca-hint">
          Hier fehlen {counted(file.more, "Zeile", "Zeilen")}, weil die Datei
          lang ist.
        </p>
      ) : null}
    </details>
  );
}

type State =
  | { step: "closed" | "loading" | "failed" }
  | { step: "ready"; files: ChangedFile[] };

async function loadChanges(source: { runId: string } | { patch: string }) {
  if ("patch" in source) {
    const response = await fetch(source.patch, { cache: "no-store" });
    if (!response.ok) throw new Error("not_loaded");
    return changedFiles(await response.text());
  }
  const response = await fetch(`/api/workspaces/${source.runId}`, {
    cache: "no-store",
  });
  if (!response.ok) throw new Error("not_loaded");
  const body = (await response.json()) as {
    workspace: { diff: string | null } | null;
  };
  return changedFiles(body.workspace?.diff ?? "");
}

export function AgentChanges({
  source,
}: {
  /** The patch kept with the agent, or what its run recorded. */
  source: { runId: string } | { patch: string };
}) {
  const [state, setState] = useState<State>({ step: "closed" });
  const load = async () => {
    setState({ step: "loading" });
    try {
      setState({ step: "ready", files: await loadChanges(source) });
    } catch {
      setState({ step: "failed" });
    }
  };
  return (
    <details
      className="disclosure ca-changes"
      onToggle={(event) => {
        if (event.currentTarget.open && state.step === "closed") void load();
      }}
    >
      <summary>
        <ChevronRight size={14} aria-hidden="true" className="chevron" />
        Änderungen ansehen
      </summary>
      {state.step === "failed" ? (
        <p className="ca-hint" role="alert">
          Die Änderungen konnten nicht geladen werden.{" "}
          <button
            type="button"
            className="ca-text-button"
            onClick={() => void load()}
          >
            Noch einmal versuchen
          </button>
        </p>
      ) : state.step !== "ready" ? (
        <p className="ca-hint" role="status">
          Lädt …
        </p>
      ) : state.files.length ? (
        <>
          <p className="ca-hint">
            {counted(state.files.length, "Datei", "Dateien")} geändert
          </p>
          {state.files.map((file, index) => (
            <FileChanges
              key={`${file.path}:${index}`}
              file={file}
              first={index === 0}
            />
          ))}
        </>
      ) : (
        <p className="ca-hint">Zuletzt hat er nichts geändert.</p>
      )}
    </details>
  );
}
