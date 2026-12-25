"use client";

import { useState } from "react";
import type { ContactView } from "@/lib/teams/customer-types";
import { Button } from "../../ui/button";
import { DeleteButton } from "../delete-button";
import { teamRequest } from "../request";
import { useOpener } from "../use-opener";
import { useRefresh } from "../use-refresh";
import { ContactTextFields, personTexts, wrongTexts } from "./customer-texts";
import { useTexts } from "./use-texts";
import { Ways } from "./ways";

/** The people at a company: how to reach them, adding and changing them. */
export function ContactList({
  customerId,
  contacts,
  mayWork,
}: {
  customerId: string;
  contacts: ContactView[];
  mayWork: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const opener = useOpener(adding);
  return (
    <section className="card settings-group" aria-labelledby="contacts-heading">
      <h3 id="contacts-heading" className="team-subheading" tabIndex={-1}>
        Kontakte
      </h3>
      {contacts.length ? (
        <ul className="customer-contacts">
          {contacts.map((contact) => (
            <Contact key={contact.id} contact={contact} mayWork={mayWork} />
          ))}
        </ul>
      ) : adding ? null : (
        <p className="subtle">Noch niemand. Mit wem sprecht ihr dort?</p>
      )}
      {adding ? (
        <ContactForm
          path={`/api/teams/customers/${customerId}/contacts`}
          onDone={() => setAdding(false)}
        />
      ) : mayWork ? (
        <div>
          <Button ref={opener} size="sm" onClick={() => setAdding(true)}>
            Kontakt hinzufügen
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function Contact({
  contact,
  mayWork,
}: {
  contact: ContactView;
  mayWork: boolean;
}) {
  const { id, name, jobTitle, email, phone, note } = contact;
  const [editing, setEditing] = useState(false);
  const opener = useOpener(editing);
  if (editing)
    return (
      <li>
        <ContactForm
          path={`/api/teams/contacts/${id}`}
          contact={contact}
          onDone={() => setEditing(false)}
        />
      </li>
    );
  return (
    <li>
      <div className="customer-head">
        <div>
          <p className="item-title wrap-anywhere">{name}</p>
          {jobTitle ? (
            <p className="item-meta wrap-anywhere">{jobTitle}</p>
          ) : null}
        </div>
        {mayWork ? (
          <Button
            ref={opener}
            size="sm"
            variant="ghost"
            aria-label={`Bearbeiten: ${name}`}
            onClick={() => setEditing(true)}
          >
            Bearbeiten
          </Button>
        ) : contact.deletable ? (
          <DeleteContact contact={contact} />
        ) : null}
      </div>
      <Ways email={email} phone={phone} />
      {note ? <p className="team-prose customer-remark">{note}</p> : null}
    </li>
  );
}

function ContactForm({
  path,
  contact,
  onDone,
}: {
  path: string;
  /** Who is changed; none when somebody is added. */
  contact?: ContactView;
  onDone: () => void;
}) {
  const { refreshing, refresh } = useRefresh();
  const { form, values, accept, changed, field } = useTexts(
    personTexts(contact),
  );
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = sending || refreshing;

  const save = async () => {
    if (!accept(wrongTexts(values))) return;
    const change = contact ? changed() : values;
    if (!Object.keys(change).length) return onDone();
    setSending(true);
    setError(null);
    const answer = await teamRequest(path, contact ? "PATCH" : "POST", change);
    setSending(false);
    if (!answer.ok) return setError(answer.message);
    refresh(onDone);
  };

  return (
    <form
      ref={form}
      className="team-form"
      aria-label={contact ? `${contact.name} bearbeiten` : "Neuer Kontakt"}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <ContactTextFields field={field} />
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="row row-wrap">
        <Button type="submit" variant="primary" size="sm" disabled={busy}>
          {contact ? "Speichern" : "Hinzufügen"}
        </Button>
        <Button size="sm" disabled={busy} onClick={onDone}>
          Abbrechen
        </Button>
      </div>
      {contact?.deletable ? <DeleteContact contact={contact} /> : null}
    </form>
  );
}

const DeleteContact = ({
  contact: { id, name, entries },
}: {
  contact: ContactView;
}) => (
  <DeleteButton
    path={`/api/teams/contacts/${id}`}
    label="Kontakt löschen"
    name={name}
    title={`${name} löschen?`}
  >
    <div className="stack">
      <p>
        {entries
          ? `Mit dem Kontakt ${entries === 1 ? "verschwindet der Eintrag" : `verschwinden die ${entries} Einträge`} im Verlauf, bei ${entries === 1 ? "dem" : "denen"} er angegeben ist. `
          : ""}
        Im Verlauf bleibt nur „hat einen Kontakt gelöscht“, ohne Namen. Das
        lässt sich nicht rückgängig machen.
      </p>
      <p>
        Steht der Name in anderen Notizen oder in Aufgaben, lösch ihn dort
        selbst.
      </p>
    </div>
  </DeleteButton>
);
