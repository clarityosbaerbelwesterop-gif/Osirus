import {
  PRIORITY_LABEL,
  TASK_PRIORITIES,
  type AbsenceView,
  type TaskPriority,
} from "@/lib/teams/task-types";
import type { MemberView } from "@/lib/teams/types";
import { dayLabel } from "@/lib/teams/words";
import { Field } from "../ui/field";

// The two choices a task has when it is created and later on its page.

/** Whom a task belongs to, with a word about someone who is away. */
export function AssigneeSelect({
  me,
  members,
  absences,
  value,
  disabled,
  onChange,
}: {
  me: string;
  members: MemberView[];
  absences: AbsenceView[];
  value: string | null;
  disabled?: boolean;
  onChange: (userId: string | null) => void;
}) {
  const absence = absences.find((one) => one.userId === value);
  return (
    <Field
      label="Zuständig"
      hint={absence ? whileAway(absence, members) : undefined}
    >
      {(props) => (
        <select
          {...props}
          className="select"
          value={value ?? ""}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value || null)}
        >
          <option value="">Noch niemand</option>
          {members.map((one) => (
            <option key={one.userId} value={one.userId}>
              {one.name}
              {one.userId === me ? " (du)" : ""}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

/** What happens to a task that goes to somebody who is away. */
function whileAway(
  { until, cover, coverId }: AbsenceView,
  members: MemberView[],
) {
  const colleague = members.find((one) => one.userId === coverId)?.name;
  const then =
    cover === "none"
      ? "Die Aufgabe wartet so lange."
      : cover === "handover" && colleague
        ? `Die KI bereitet sie vor, dann übernimmt ${colleague}.`
        : "Die KI arbeitet daran und hinterlässt einen Bericht.";
  return `Abwesend bis ${dayLabel(until)}. ${then}`;
}

export function PrioritySelect({
  value,
  disabled,
  onChange,
}: {
  value: TaskPriority;
  disabled?: boolean;
  onChange: (priority: TaskPriority) => void;
}) {
  return (
    <Field label="Priorität">
      {(props) => (
        <select
          {...props}
          className="select"
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value as TaskPriority)}
        >
          {TASK_PRIORITIES.map((one) => (
            <option key={one} value={one}>
              {PRIORITY_LABEL[one]}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}
