"use client";

import type { CustomerView } from "@/lib/teams/customer-types";
import { useChoices } from "../use-choices";
import { OwnerSelect, StateSelect, type Team } from "./customer-selects";

/** How it stands with a customer and who looks after them: stored at once. */
export function CustomerFields({
  team,
  customer,
  mayWork,
}: {
  team: Team;
  customer: Pick<CustomerView, "id" | "state" | "ownerId">;
  mayWork: boolean;
}) {
  const { shown, change, error, saved } = useChoices(
    `/api/teams/customers/${customer.id}`,
    { state: customer.state, ownerId: customer.ownerId },
  );
  return (
    <div className="team-fields">
      <StateSelect
        value={shown.state}
        disabled={!mayWork}
        onChange={(state) => void change({ state })}
      />
      <OwnerSelect
        team={team}
        value={shown.ownerId}
        disabled={!mayWork}
        onChange={(ownerId) => void change({ ownerId })}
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
