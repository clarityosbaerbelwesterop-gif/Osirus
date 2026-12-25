import {
  CUSTOMER_STATE_LABEL,
  CUSTOMER_STATES,
  type CustomerState,
} from "@/lib/teams/customer-types";
import type { AbsenceView } from "@/lib/teams/task-types";
import type { MemberView } from "@/lib/teams/types";
import { dayLabel } from "@/lib/teams/words";
import { Field } from "../../ui/field";

/** The people of the team, as the customer screens need them. */
export type Team = {
  me: string;
  members: MemberView[];
  absences: AbsenceView[];
};

export function StateSelect({
  value,
  disabled,
  onChange,
}: {
  value: CustomerState;
  disabled?: boolean;
  onChange: (state: CustomerState) => void;
}) {
  return (
    <Field label="Stand">
      {(props) => (
        <select
          {...props}
          className="select"
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value as CustomerState)}
        >
          {CUSTOMER_STATES.map((one) => (
            <option key={one} value={one}>
              {CUSTOMER_STATE_LABEL[one]}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

/** Who looks after a customer or a deal. */
export function OwnerSelect({
  team: { me, members, absences },
  label = "Zuständig",
  value,
  disabled,
  onChange,
}: {
  team: Team;
  label?: string;
  value: string | null;
  disabled?: boolean;
  onChange: (userId: string | null) => void;
}) {
  const absence = absences.find((one) => one.userId === value);
  return (
    <Field
      label={label}
      hint={absence ? `Abwesend bis ${dayLabel(absence.until)}.` : undefined}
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
