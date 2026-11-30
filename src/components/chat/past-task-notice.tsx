import type { Route } from "next";
import Link from "next/link";

/**
 * In the composer's place on a past agent task: the Rouge Agent left the
 * product (owner's decision 2026-11-30), so the task is read-only and the
 * person is pointed to where new work happens.
 */
export function PastTaskNotice() {
  return (
    <div className="ra-locked" role="region" aria-label="Früherer Auftrag">
      <p>
        <strong>Ein früherer Auftrag, nur zum Lesen.</strong> Neue Aufgaben
        erledigen Agents, deine Bots und Code.
      </p>
      <span className="ra-locked-actions">
        <Link className="btn btn-primary" href={"/app" as Route}>
          Zu Agents
        </Link>
        <Link className="btn btn-secondary" href={"/app/coding" as Route}>
          Code öffnen
        </Link>
      </span>
    </div>
  );
}
