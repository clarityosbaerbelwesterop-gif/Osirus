"use client";

import { Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  TASK_LIMITS,
  type AbsenceView,
  type TaskPriority,
} from "@/lib/teams/task-types";
import type { MemberView } from "@/lib/teams/types";
import { Button } from "../ui/button";
import { Field } from "../ui/field";
import { teamRequest } from "./request";
import { useTaskNote } from "./task-notes";
import { AssigneeSelect, PrioritySelect } from "./task-selects";
import { useRefresh } from "./use-refresh";

type Props = {
  me: string;
  members: MemberView[];
  absences: AbsenceView[];
  /** The list shows one's own tasks: a new one is meant for oneself. */
  forMe: boolean;
};

/** Put a task into the team, for oneself, a colleague or nobody yet. */
export function NewTask(props: Props) {
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const wasOpen = useRef(false);
  // The form is gone once it is closed: the focus returns to its button.
  useEffect(() => {
    if (!open && wasOpen.current) opener.current?.focus();
    wasOpen.current = open;
  }, [open]);
  if (open) return <TaskForm {...props} onDone={() => setOpen(false)} />;
  return (
    <div>
      <Button
        ref={opener}
        variant="primary"
        icon={Plus}
        onClick={() => setOpen(true)}
      >
        Neue Aufgabe
      </Button>
    </div>
  );
}

function TaskForm({
  me,
  members,
  absences,
  forMe,
  onDone,
}: Props & { onDone: () => void }) {
  const note = useTaskNote();
  const { refreshing, refresh } = useRefresh();
  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");
  const [assigneeId, setAssigneeId] = useState<string | null>(
    forMe ? me : null,
  );
  const [priority, setPriority] = useState<TaskPriority>("normal");
  const [dueOn, setDueOn] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = sending || refreshing;

  const submit = async () => {
    if (!title.trim()) return setError("Die Aufgabe braucht einen Titel.");
    setSending(true);
    setError(null);
    const answer = await teamRequest<{ task: { id: string } }>(
      "/api/teams/tasks",
      "POST",
      { title, detail, priority, dueOn: dueOn || null, assigneeId },
    );
    setSending(false);
    if (!answer.ok) return setError(answer.message);
    refresh(() => {
      note({
        text: `„${title.trim()}“ ist angelegt.`,
        taskId: answer.body.task.id,
      });
      onDone();
    });
  };

  return (
    <form
      className="team-form team-form-boxed"
      aria-label="Neue Aufgabe"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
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
      <Field label="Beschreibung (freiwillig)">
        {(props) => (
          <textarea
            {...props}
            className="textarea"
            rows={4}
            value={detail}
            maxLength={TASK_LIMITS.detail}
            onChange={(event) => setDetail(event.target.value)}
          />
        )}
      </Field>
      <div className="team-fields">
        <AssigneeSelect
          me={me}
          members={members}
          absences={absences}
          value={assigneeId}
          onChange={setAssigneeId}
        />
        <PrioritySelect value={priority} onChange={setPriority} />
        <Field label="Fällig am (freiwillig)">
          {(props) => (
            <input
              {...props}
              className="input"
              type="date"
              value={dueOn}
              onChange={(event) => setDueOn(event.target.value)}
            />
          )}
        </Field>
      </div>
      <div className="row row-wrap">
        <Button type="submit" variant="primary" disabled={busy}>
          Aufgabe anlegen
        </Button>
        <Button disabled={busy} onClick={onDone}>
          Abbrechen
        </Button>
      </div>
    </form>
  );
}
