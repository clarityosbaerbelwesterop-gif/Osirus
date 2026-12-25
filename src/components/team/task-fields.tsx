"use client";

import { useRef, useState } from "react";
import {
  STATE_LABEL,
  TASK_STATES,
  type AbsenceView,
  type TaskDetail,
  type TaskState,
} from "@/lib/teams/task-types";
import type { MemberView } from "@/lib/teams/types";
import { Field } from "../ui/field";
import { teamRequest } from "./request";
import { AssigneeSelect, PrioritySelect } from "./task-selects";
import { useRefresh } from "./use-refresh";

type Fields = Pick<TaskDetail, "state" | "priority" | "assigneeId">;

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
  task: Fields & Pick<TaskDetail, "id" | "updatedAt">;
  mayWork: boolean;
}) {
  const { refresh } = useRefresh();
  // What was chosen here, until the page shows a later state of the task.
  const [chosen, setChosen] = useState({
    on: "",
    fields: {} as Partial<Fields>,
  });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const waiting = useRef<Partial<Fields>>({});
  const sending = useRef(false);
  const shown: Fields = {
    state: task.state,
    priority: task.priority,
    assigneeId: task.assigneeId,
    ...(chosen.on === task.updatedAt ? chosen.fields : {}),
  };

  const change = async (field: Partial<Fields>) => {
    setChosen({
      on: task.updatedAt,
      fields: {
        ...(chosen.on === task.updatedAt ? chosen.fields : {}),
        ...field,
      },
    });
    setError(null);
    setSaved(false);
    Object.assign(waiting.current, field);
    // One request at a time, so quick choices are stored in their order.
    if (sending.current) return;
    sending.current = true;
    while (Object.keys(waiting.current).length) {
      const next = waiting.current;
      waiting.current = {};
      const answer = await teamRequest(
        `/api/teams/tasks/${task.id}`,
        "PATCH",
        next,
      );
      if (answer.ok) continue;
      waiting.current = {};
      sending.current = false;
      setChosen({ on: "", fields: {} });
      setError(answer.message);
      return refresh();
    }
    sending.current = false;
    refresh(() => setSaved(true));
  };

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
