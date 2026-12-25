"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  CUSTOMER_KINDS,
  KIND_LABEL,
  type CustomerKind,
  type CustomerState,
} from "@/lib/teams/customer-types";
import { Button } from "../../ui/button";
import { teamRequest } from "../request";
import { OwnerSelect, StateSelect, type Team } from "./customer-selects";
import {
  CustomerTextFields,
  customerTexts,
  wrongTexts,
} from "./customer-texts";
import { SimilarCustomers } from "./similar-customers";
import { useTexts } from "./use-texts";
import { customerHref } from "./views";

/** Add a company or a private customer, then go on on their page. */
export function NewCustomer({
  team,
  state: preset,
  onCancel,
}: {
  team: Team;
  /** The state the list shows, so that whoever is added belongs there. */
  state: CustomerState;
  onCancel: () => void;
}) {
  const router = useRouter();
  const [leaving, leave] = useTransition();
  const [kind, setKind] = useState<CustomerKind>("company");
  const { form, values, accept, field } = useTexts(customerTexts());
  const [state, setState] = useState(preset);
  const [ownerId, setOwnerId] = useState<string | null>(team.me);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = sending || leaving;
  // What was typed into the field the other kind has is not sent along.
  const { website, jobTitle, ...shared } = values;
  const typed = {
    ...shared,
    ...(kind === "company" ? { website } : { jobTitle }),
  };

  const create = async () => {
    if (!accept(wrongTexts(typed))) return;
    setSending(true);
    setError(null);
    const answer = await teamRequest<{ customer: { id: string } }>(
      "/api/teams/customers",
      "POST",
      { ...typed, kind, state, ownerId },
    );
    setSending(false);
    if (!answer.ok) return setError(answer.message);
    leave(() => router.push(customerHref(answer.body.customer.id)));
  };

  return (
    <form
      ref={form}
      className="team-form team-form-boxed"
      aria-label="Neuer Kunde"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <fieldset className="fieldset">
        <legend className="field-label">Wer ist es?</legend>
        <div className="segmented customer-choice">
          {CUSTOMER_KINDS.map((one) => (
            <label key={one}>
              <input
                type="radio"
                name="kind"
                checked={kind === one}
                onChange={() => setKind(one)}
              />
              {KIND_LABEL[one]}
            </label>
          ))}
        </div>
      </fieldset>
      <CustomerTextFields kind={kind} field={field} />
      <div className="team-fields">
        <StateSelect value={state} onChange={setState} />
        <OwnerSelect team={team} value={ownerId} onChange={setOwnerId} />
      </div>
      <SimilarCustomers
        name={values.name}
        website={kind === "company" ? website : ""}
        email={values.email}
      />
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="row row-wrap">
        <Button type="submit" variant="primary" disabled={busy}>
          Kunden anlegen
        </Button>
        <Button disabled={busy} onClick={onCancel}>
          Abbrechen
        </Button>
      </div>
    </form>
  );
}
