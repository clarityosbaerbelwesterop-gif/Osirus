"use client";

import { useState } from "react";
import { TASK_LIMITS } from "@/lib/teams/task-types";
import { Button } from "../ui/button";
import { Field } from "../ui/field";
import { teamRequest } from "./request";
import { useRefresh } from "./use-refresh";

/** Write into the history of a task. */
export function CommentForm({ id }: { id: string }) {
  const { refreshing, refresh } = useRefresh();
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const idle = !sending && !refreshing && Boolean(body.trim());

  const send = async () => {
    if (!idle) return;
    setSending(true);
    setError(null);
    const answer = await teamRequest(
      `/api/teams/tasks/${id}/comments`,
      "POST",
      { body },
    );
    setSending(false);
    if (!answer.ok) return setError(answer.message);
    refresh(() => {
      setBody("");
      setNote("Dein Kommentar steht im Verlauf.");
    });
  };

  return (
    <form
      className="team-comment-form"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <Field label="Kommentar" error={error}>
        {(props) => (
          <textarea
            {...props}
            className="textarea"
            rows={3}
            value={body}
            maxLength={TASK_LIMITS.comment}
            readOnly={sending || refreshing}
            onChange={(event) => {
              setBody(event.target.value);
              setNote("");
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey))
                return;
              event.preventDefault();
              void send();
            }}
          />
        )}
      </Field>
      <div className="row row-wrap">
        <Button type="submit" size="sm" disabled={!idle}>
          Kommentieren
        </Button>
        <span className="team-note" role="status">
          {note}
        </span>
      </div>
    </form>
  );
}
