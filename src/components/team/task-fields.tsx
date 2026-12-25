"use client";

import {
  STATE_LABEL,
  TASK_STATES,
  type AbsenceView,
  type TaskDetail,
  type TaskState,
} from "@/lib/teams/task-types";
import type { MemberView } from "@/lib/teams/types";
import { Field } from "../ui/field";
import { AssigneeSelect, PrioritySelect } from "./task-selects";
import { useChoices } from "./use-choices";

/** State, person and priority of a task: a choice is stored at once. */
export function TaskFields({
  me,
  members,
  absences,
  task,
  mayWork,
}: {
  me: string;
  members: MemberView[];
  absences: AbsenceView[];
  task: Pick<TaskDetail, "id" | "state" | "priority" | "assigneeId">;
  mayWork: boolean;
}) {
  const { shown, change, error, saved } = useChoices(
    `/api/teams/tasks/${task.id}`,
    {
      state: task.state,
      priority: task.priority,
      assigneeId: task.assigneeId,
    },
  );

  return (
    <div className="team-fields">
      <Field label="Status">
        {(props) => (
          <select
            {...props}
            className="select"
            value={shown.state}
            disabled={!mayWork}
            onChange={(event) =>
              void change({ state: event.target.value as TaskState })
            }
          >
            {TASK_STATES.map((one) => (
              <option key={one} value={one}>
                {STATE_LABEL[one]}
              </option>
            ))}
          </select>
        )}
      </Field>
      <AssigneeSelect
        me={me}
        members={members}
        absences={absences}
        value={shown.assigneeId}
        disabled={!mayWork}
        onChange={(assigneeId) => void change({ assigneeId })}
      />
      <PrioritySelect
        value={shown.priority}
        disabled={!mayWork}
        onChange={(priority) => void change({ priority })}
      />
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <p className="team-note" role="status">
        {saved ? "Gespeichert." : ""}
      </p>
    </div>
  );
}
