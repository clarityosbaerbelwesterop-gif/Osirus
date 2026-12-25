import type { Route } from "next";
import { DeleteButton } from "./delete-button";

/** Delete a task with everything in its history. */
export const DeleteTask = ({ id, title }: { id: string; title: string }) => (
  <DeleteButton
    path={`/api/teams/tasks/${id}`}
    label="Aufgabe löschen"
    title={`„${title}“ löschen?`}
    next={"/app/team" as Route}
  >
    Der ganze Verlauf wird mitgelöscht, auch Kommentare und Berichte der KI. Das
    lässt sich nicht rückgängig machen. Ist die Aufgabe fertig, setz sie
    stattdessen auf „Erledigt“.
  </DeleteButton>
);
