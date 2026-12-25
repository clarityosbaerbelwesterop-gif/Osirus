import {
  ArrowRightLeft,
  CircleAlert,
  Hourglass,
  PencilLine,
  Plus,
  RefreshCw,
  Sparkles,
  UserRound,
  UserRoundX,
  type LucideIcon,
} from "lucide-react";
import {
  actorOf,
  eventText,
  nameOf,
  type TaskEvent,
  type TaskEventKind,
} from "@/lib/teams/task-types";
import { initials, whenLabel } from "@/lib/teams/words";
import { Badge } from "../ui/badge";
import { ReportText } from "./report-text";

const SIGN: Record<
  Exclude<TaskEventKind, "comment">,
  { icon: LucideIcon; tone: string }
> = {
  created: { icon: Plus, tone: "tone-muted" },
  edited: { icon: PencilLine, tone: "tone-muted" },
  assigned: { icon: UserRound, tone: "tone-muted" },
  unassigned: { icon: UserRoundX, tone: "tone-muted" },
  state: { icon: RefreshCw, tone: "tone-muted" },
  report: { icon: Sparkles, tone: "tone-accent" },
  handover: { icon: ArrowRightLeft, tone: "tone-accent" },
  refused: { icon: Hourglass, tone: "tone-warning" },
  failed: { icon: CircleAlert, tone: "tone-warning" },
};

/** Who did what to a task, oldest first. What the AI did says so. */
export function TaskHistory({
  history,
  now,
}: {
  history: TaskEvent[];
  now: Date;
}) {
  return (
    <ol className="team-history" aria-labelledby="history-heading">
      {history.map((event) => (
        <li key={event.id} className="team-event">
          <Sign event={event} />
          {event.kind === "report" ? (
            <Report event={event} now={now} />
          ) : event.kind === "comment" ? (
            <div className="team-comment">
              <p className="team-event-line wrap-anywhere">
                <strong>{nameOf(event.actor)}</strong>{" "}
                <Moment of={event} now={now} />
              </p>
              <p className="team-prose">{event.body}</p>
            </div>
          ) : (
            <p className="team-event-line wrap-anywhere">
              <strong>{actorOf(event)}</strong> {eventText(event)}{" "}
              <Moment of={event} now={now} />
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}

function Sign({ event }: { event: TaskEvent }) {
  if (event.kind === "comment")
    return (
      <span className="avatar team-avatar-sm" aria-hidden="true">
        {initials(nameOf(event.actor))}
      </span>
    );
  const { icon: Icon, tone } = SIGN[event.kind];
  return (
    <span className={`team-event-sign ${tone}`} aria-hidden="true">
      <Icon size={14} />
    </span>
  );
}

const Moment = ({ of, now }: { of: TaskEvent; now: Date }) => (
  <time className="team-event-time" dateTime={of.createdAt}>
    {whenLabel(of.createdAt, now)}
  </time>
);

/** Set apart from what people write, and it says who wrote it, for whom. */
function Report({ event, now }: { event: TaskEvent; now: Date }) {
  return (
    <article className="team-report" aria-label="Bericht der KI">
      <header className="team-report-head">
        <Badge tone="accent" icon={Sparkles}>
          KI-Bericht
        </Badge>
        <Moment of={event} now={now} />
      </header>
      <p className="team-report-origin">
        {`Von der KI geschrieben, in Vertretung für ${event.actor.name ?? "ein ehemaliges Mitglied"}. Verschickt oder zugesagt hat sie nichts. Prüfe den Text, bevor du ihn verwendest.`}
      </p>
      <ReportText text={event.body ?? ""} />
    </article>
  );
}
