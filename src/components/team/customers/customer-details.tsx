"use client";

import { NotebookPen } from "lucide-react";
import { useState } from "react";
import { KIND_LABEL, type CustomerView } from "@/lib/teams/customer-types";
import { Button } from "../../ui/button";
import { teamRequest } from "../request";
import { useOpener } from "../use-opener";
import { useRefresh } from "../use-refresh";
import {
  CustomerTextFields,
  customerTexts,
  wrongTexts,
} from "./customer-texts";
import { goToEntryForm } from "./entry-form";
import { useTexts } from "./use-texts";
import { Ways } from "./ways";

/** Who a customer is and how to reach them, and changing it. */
export function CustomerDetails({
  customer,
  mayWork,
}: {
  customer: CustomerView;
  mayWork: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const opener = useOpener(editing);
  if (editing)
    return (
      <EditCustomer customer={customer} onDone={() => setEditing(false)} />
    );
  const { kind, name, jobTitle, website, email, phone, city, note } = customer;
  const reachable = website || email || phone || city;
  return (
    <>
      <header className="customer-head">
        <div>
          <h2 id="customer-heading" className="team-task-title wrap-anywhere">
            {name}
          </h2>
          <p className="item-meta wrap-anywhere">
            {jobTitle ? `${KIND_LABEL[kind]} · ${jobTitle}` : KIND_LABEL[kind]}
          </p>
        </div>
        {mayWork ? (
          <Button
            ref={opener}
            size="sm"
            variant="ghost"
            onClick={() => setEditing(true)}
          >
            Bearbeiten
          </Button>
        ) : null}
      </header>
      <Ways website={website} email={email} phone={phone} city={city} />
      {note ? <p className="team-prose">{note}</p> : null}
      {reachable || note ? null : (
        <p className="subtle">Noch keine Kontaktdaten.</p>
      )}
      {mayWork ? (
        // On a phone the history is far down, and a call is written down
        // right after it.
        <div className="customer-to-entry">
          <Button size="sm" icon={NotebookPen} onClick={goToEntryForm}>
            Eintrag schreiben
          </Button>
        </div>
      ) : null}
    </>
  );
}

function EditCustomer({
  customer,
  onDone,
}: {
  customer: CustomerView;
  onDone: () => void;
}) {
  const { refreshing, refresh } = useRefresh();
  const { form, values, accept, changed, field } = useTexts(
    customerTexts(customer),
  );
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = sending || refreshing;

  const save = async () => {
    if (!accept(wrongTexts(values))) return;
    // Only what is different: the history names every changed part.
    const change = changed();
    if (!Object.keys(change).length) return onDone();
    setSending(true);
    setError(null);
    const answer = await teamRequest(
      `/api/teams/customers/${customer.id}`,
      "PATCH",
      change,
    );
    setSending(false);
    if (!answer.ok) return setError(answer.message);
    refresh(onDone);
  };

  return (
    <form
      ref={form}
      className="team-form"
      aria-labelledby="customer-heading"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2 id="customer-heading">
        {customer.kind === "company" ? "Firma bearbeiten" : "Kunden bearbeiten"}
      </h2>
      <CustomerTextFields kind={customer.kind} field={field} />
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="row row-wrap">
        <Button type="submit" variant="primary" size="sm" disabled={busy}>
          Speichern
        </Button>
        <Button size="sm" disabled={busy} onClick={onDone}>
          Abbrechen
        </Button>
      </div>
    </form>
  );
}
