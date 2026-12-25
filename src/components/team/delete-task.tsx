"use client";

import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { teamRequest } from "./request";

/** Delete a task with everything in its history. */
export function DeleteTask({ id, title }: { id: string; title: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    setError(null);
    const answer = await teamRequest(`/api/teams/tasks/${id}`, "DELETE");
    if (!answer.ok) {
      setBusy(false);
      return setError(answer.message);
    }
    router.replace("/app/team" as Route);
    router.refresh();
  };
  return (
    <div className="stack">
      <div>
        <ConfirmDialog
          trigger={
            <button
              type="button"
              className="btn btn-danger-quiet btn-sm"
              disabled={busy}
            >
              Aufgabe löschen
            </button>
          }
          title={`„${title}“ löschen?`}
          description="Der ganze Verlauf wird mitgelöscht, auch Kommentare und Berichte der KI. Das lässt sich nicht rückgängig machen. Ist die Aufgabe fertig, setz sie stattdessen auf „Erledigt“."
          confirmLabel="Endgültig löschen"
          onConfirm={() => void remove()}
        />
      </div>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
