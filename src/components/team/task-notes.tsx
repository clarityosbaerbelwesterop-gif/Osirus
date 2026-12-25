"use client";

import type { Route } from "next";
import Link from "next/link";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { TaskState } from "@/lib/teams/task-types";
import { Button } from "../ui/button";
import { teamRequest } from "./request";
import { useRefresh } from "./use-refresh";

type Note = {
  text: string;
  /** Leads to the task the note speaks of. */
  taskId?: string;
  /** Puts a task back into the state it was in. */
  undo?: { id: string; state: TaskState };
};

const NoteContext = createContext<(note: Note) => void>(() => {});

/** Say what just happened to a task, also when it left the list by that. */
export const useTaskNote = () => useContext(NoteContext);

export function TaskNotes({ children }: { children: ReactNode }) {
  const { refreshing, refresh } = useRefresh();
  const [note, setNote] = useState<Note | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // The row that was pressed is gone from the list, and the focus with it.
  useEffect(() => {
    if (note?.undo) box.current?.focus({ preventScroll: true });
  }, [note]);

  const undo = async ({ id, state }: NonNullable<Note["undo"]>) => {
    setBusy(true);
    const answer = await teamRequest(`/api/teams/tasks/${id}`, "PATCH", {
      state,
    });
    setBusy(false);
    if (!answer.ok) return setNote({ text: answer.message });
    refresh(() => setNote({ text: "Rückgängig gemacht." }));
  };

  return (
    <NoteContext.Provider value={setNote}>
      {children}
      <div className="team-toast" role="status" tabIndex={-1} ref={box}>
        {note ? (
          <div className="team-toast-note" key={note.text}>
            <p className="wrap-anywhere">{note.text}</p>
            {note.undo ? (
              <Button
                size="sm"
                disabled={busy || refreshing}
                onClick={() => void undo(note.undo!)}
              >
                Rückgängig
              </Button>
            ) : note.taskId ? (
              <Link
                className="btn btn-secondary btn-sm"
                href={`/app/team/tasks/${note.taskId}` as Route}
              >
                Öffnen
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>
    </NoteContext.Provider>
  );
}
