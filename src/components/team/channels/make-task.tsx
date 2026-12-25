"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useState } from "react";
import { taskDetail, taskTitle } from "@/lib/teams/channel-text";
import type { MessageView } from "@/lib/teams/channel-types";
import { TASK_LIMITS } from "@/lib/teams/task-types";
import { Button } from "../../ui/button";
import { Field } from "../../ui/field";
import { teamRequest } from "../request";
import { AssigneeSelect } from "../task-selects";
import { usePeople } from "./hub";
import { messageId, type Placed } from "./message";

/** Make a task from a message. */
export function MakeTask({
  at,
  onMade,
  onClose,
}: {
  at: Placed | null;
  /** The message as it is now, with its task. */
  onMade: (messages: MessageView[]) => void;
  onClose: () => void;
}) {
  // While the dialog closes it still shows what it was about.
  const [last, setLast] = useState(at);
  if (at && at !== last) setLast(at);
  return (
    <Dialog.Root
      open={at !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="overlay" />
        <Dialog.Popup
          className="dialog channel-dialog"
          // Back to the message, or to the task that stands there now.
          finalFocus={() => {
            const row =
              last &&
              document.getElementById(
                messageId(last.message.id, last.inThread),
              );
            return row?.querySelector<HTMLElement>(".channel-task") ?? row;
          }}
        >
          <Dialog.Title className="dialog-title">
            Aufgabe aus dieser Nachricht
          </Dialog.Title>
          <Dialog.Description className="dialog-description">
            An der Nachricht steht danach, wie weit die Aufgabe ist.
          </Dialog.Description>
          {last ? (
            <Fields message={last.message} onMade={onMade} onClose={onClose} />
          ) : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Fields({
  message,
  onMade,
  onClose,
}: {
  message: MessageView;
  onMade: (messages: MessageView[]) => void;
  onClose: () => void;
}) {
  const { me, members, absences } = usePeople();
  const [title, setTitle] = useState(() =>
    taskTitle(message.body, TASK_LIMITS.title),
  );
  const [assigneeId, setAssigneeId] = useState<string | null>(null);
  const [dueOn, setDueOn] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const detail = taskDetail(message.body, TASK_LIMITS);

  const make = async () => {
    if (!title.trim()) return setError("Die Aufgabe braucht einen Titel.");
    setBusy(true);
    const answer = await teamRequest<{ messages: MessageView[] }>(
      "/api/teams/tasks",
      "POST",
      {
        title,
        detail,
        dueOn: dueOn || null,
        assigneeId,
        messageId: message.id,
      },
    );
    setBusy(false);
    if (!answer.ok) return setError(answer.message);
    onMade(answer.body.messages);
    onClose();
  };

  return (
    <form
      className="channel-form"
      onSubmit={(event) => {
        event.preventDefault();
        void make();
      }}
    >
      <Field
        label="Titel"
        hint={
          detail
            ? "Der Text der Nachricht kommt in die Beschreibung."
            : undefined
        }
        error={error}
      >
        {(props) => (
          <input
            {...props}
            className="input"
            value={title}
            maxLength={TASK_LIMITS.title}
            autoComplete="off"
            onChange={(event) => setTitle(event.target.value)}
          />
        )}
      </Field>
      <AssigneeSelect
        me={me.userId}
        members={members}
        absences={absences}
        value={assigneeId}
        onChange={setAssigneeId}
      />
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
      <div className="dialog-actions">
        <Dialog.Close className="btn btn-secondary" disabled={busy}>
          Abbrechen
        </Dialog.Close>
        <Button type="submit" variant="primary" disabled={busy}>
          Aufgabe anlegen
        </Button>
      </div>
    </form>
  );
}
