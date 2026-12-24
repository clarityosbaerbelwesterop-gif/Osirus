"use client";

import { useState } from "react";
import { TASK_LIMITS, type TaskDetail } from "@/lib/teams/task-types";
import { Button } from "../ui/button";
import { Field } from "../ui/field";
import { teamRequest } from "./request";
import { useOpener } from "./use-opener";
import { useRefresh } from "./use-refresh";

type Text = Pick<TaskDetail, "id" | "title" | "detail" | "dueOn">;

/** What a task is about, and changing it. */
export function TaskText({ task, mayWork }: { task: Text; mayWork: boolean }) {
  const [editing, setEditing] = useState(false);
  const opener = useOpener(editing);
  if (editing) return <EditText task={task} onDone={() => setEditing(false)} />;
  return (
    <>
      <header className="team-section-head">
        <h2 id="task-heading" className="team-task-title wrap-anywhere">
          {task.title}
        </h2>
        {mayWork ? (
          <Button
            ref={opener}
            size="sm"
            variant="ghost"
            onClick={() => setEditing(true)}
          >
            Bearbeiten
          </Button>
        ) : null}
      </header>
      {task.detail ? (
        <p className="team-prose">{task.detail}</p>
      ) : (
        <p className="subtle">Ohne Beschreibung.</p>
      )}
    </>
  );
}

function EditText({ task, onDone }: { task: Text; onDone: () => void }) {
  const { refreshing, refresh } = useRefresh();
  const [title, setTitle] = useState(task.title);
  const [detail, setDetail] = useState(task.detail);
  const [dueOn, setDueOn] = useState(task.dueOn ?? "");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = sending || refreshing;

  const save = async () => {
    if (!title.trim()) return setError("Die Aufgabe braucht einen Titel.");
    // Only what is different: the history names every changed part.
    const change = {
      ...(title.trim() !== task.title ? { title } : {}),
      ...(detail.trim() !== task.detail ? { detail } : {}),
      ...((dueOn || null) !== task.dueOn ? { dueOn: dueOn || null } : {}),
    };
    if (!Object.keys(change).length) return onDone();
    setSending(true);
    setError(null);
    const answer = await teamRequest(
      `/api/teams/tasks/${task.id}`,
      "PATCH",
      change,
    );
    setSending(false);
    if (!answer.ok) return setError(answer.message);
    refresh(onDone);
  };

  return (
    <form
      className="team-form"
      aria-labelledby="task-heading"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2 id="task-heading">Aufgabe bearbeiten</h2>
      <Field label="Titel" error={error}>
        {(props) => (
          <input
            {...props}
            className="input"
            autoFocus
            value={title}
            maxLength={TASK_LIMITS.title}
            autoComplete="off"
            onChange={(event) => setTitle(event.target.value)}
          />
        )}
      </Field>
      <Field label="Beschreibung">
        {(props) => (
          <textarea
            {...props}
            className="textarea"
            rows={8}
            value={detail}
            maxLength={TASK_LIMITS.detail}
            onChange={(event) => setDetail(event.target.value)}
          />
        )}
      </Field>
      <Field label="Fällig am">
        {(props) => (
          <input
            {...props}
            className="input team-date"
            type="date"
            value={dueOn}
            onChange={(event) => setDueOn(event.target.value)}
          />
        )}
      </Field>
      <div className="row row-wrap">
        <Button type="submit" variant="primary" size="sm" disabled={busy}>
          Speichern
        </Button>
        <Button size="sm" disabled={busy} onClick={onDone}>
          Abbrechen
        </Button>
      </div>
    </form>
  );
}
