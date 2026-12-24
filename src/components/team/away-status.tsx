import { ChevronRight } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import {
  coverText,
  type AbsenceView,
  type CoveredTask,
} from "@/lib/teams/task-types";
import type { MemberView } from "@/lib/teams/types";
import { dayLabel } from "@/lib/teams/words";
import { ComeBack, MarkRead } from "./come-back";
import { TaskSign } from "./task-sign";

/** So many are listed at once; the rest opens on request. */
const SHOWN = 6;

/**
 * Above the tasks: that one is away oneself, and what the AI did with one's
 * tasks meanwhile. The latter stays until the person has read it.
 */
export function AwayStatus({
  members,
  absence,
  covered,
  now = new Date(),
}: {
  members: MemberView[];
  /** The reader's own, while it lasts. */
  absence: AbsenceView | undefined;
  covered: CoveredTask[];
  now?: Date;
}) {
  if (!absence && !covered.length) return null;
  const nameOf = (userId: string | null) =>
    members.find((one) => one.userId === userId)?.name;
  const rows = covered.map((one) => (
    <li key={one.taskId}>
      <TaskSign state={one.state} size={16} />
      <p className="wrap-anywhere">
        <Link href={`/app/team/tasks/${one.taskId}` as Route}>{one.title}</Link>
        <span className="subtle">
          {`: ${outcome(one, nameOf(one.colleagueId))}`}
        </span>
      </p>
    </li>
  ));
  return (
    <section
      className="card settings-group team-away"
      aria-labelledby="away-heading"
    >
      <header className="team-section-head">
        <h2 id="away-heading">
          {absence
            ? `Du bist bis ${dayLabel(absence.until, now)} abwesend`
            : "Während du weg warst"}
        </h2>
        <div className="row row-wrap">
          {absence ? (
            <>
              <Link
                className="btn btn-ghost btn-sm"
                href={"/app/team/members" as Route}
              >
                Ändern
              </Link>
              <ComeBack />
            </>
          ) : (
            <MarkRead />
          )}
        </div>
      </header>
      {absence ? (
        <p className="subtle">
          {coverText(absence.cover, nameOf(absence.coverId))}
        </p>
      ) : null}
      {rows.length ? (
        <ul className="team-covered">{rows.slice(0, SHOWN)}</ul>
      ) : null}
      {rows.length > SHOWN ? (
        <details className="disclosure">
          <summary>
            <ChevronRight size={14} aria-hidden="true" className="chevron" />
            {rows.length === SHOWN + 1
              ? "Noch eine Aufgabe"
              : `Noch ${rows.length - SHOWN} Aufgaben`}
          </summary>
          <ul className="team-covered">{rows.slice(SHOWN)}</ul>
        </details>
      ) : null}
    </section>
  );
}

function outcome({ outcome }: CoveredTask, colleague?: string) {
  switch (outcome) {
    case "reported":
      return "Bericht der KI liegt bereit";
    case "handed_over":
      return colleague ? `ging an ${colleague}` : "wurde übergeben";
    case "refused":
      return "nicht bearbeitet, dein Kontingent war aufgebraucht";
    case "failed":
      return "nicht bearbeitet, ein Bericht kam nicht zustande";
  }
}
