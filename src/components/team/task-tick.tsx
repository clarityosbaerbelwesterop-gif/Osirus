"use client";

import { useState } from "react";
import type { TaskView } from "@/lib/teams/task-types";
import { teamRequest } from "./request";
import { useTaskNote } from "./task-notes";
import { TaskSign } from "./task-sign";
import { useRefresh } from "./use-refresh";

/** The sign in front of a task in the list; pressing it finishes the task. */
export function TaskTick({
  task: { id, title, state },
}: {
  task: Pick<TaskView, "id" | "title" | "state">;
}) {
  const note = useTaskNote();
  const { refreshing, refresh } = useRefresh();
  const [busy, setBusy] = useState(false);
  const done = state === "done";
  const change = async () => {
    setBusy(true);
    const answer = await teamRequest(`/api/teams/tasks/${id}`, "PATCH", {
      state: done ? "open" : "done",
    });
    setBusy(false);
    if (!answer.ok) return note({ text: answer.message });
    refresh(() =>
      note({
        text: done
          ? `„${title}“ ist wieder offen.`
          : `„${title}“ ist erledigt.`,
        undo: { path: `/api/teams/tasks/${id}`, change: { state } },
      }),
    );
  };
  const label = done
    ? `„${title}“ wieder öffnen`
    : `„${title}“ als erledigt markieren`;
  return (
    <button
      type="button"
      className="team-tick"
      aria-label={label}
      title={done ? "Wieder öffnen" : "Als erledigt markieren"}
      disabled={busy || refreshing}
      onClick={() => void change()}
    >
      <TaskSign state={state} />
    </button>
  );
}
