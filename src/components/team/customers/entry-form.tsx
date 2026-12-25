"use client";

import { useState } from "react";
import {
  CUSTOMER_LIMITS,
  ENTRY_KINDS,
  ENTRY_LABEL,
  type ContactView,
  type EntryKind,
} from "@/lib/teams/customer-types";
import { today } from "@/lib/teams/words";
import { Button } from "../../ui/button";
import { Field } from "../../ui/field";
import { teamRequest } from "../request";
import { useRefresh } from "../use-refresh";
import { TextArea, TextField } from "./text-field";

const FORM = "neuer-eintrag";

/** Leads to the form from the top of the page. */
export const goToEntryForm = () =>
  document.getElementById(FORM)?.querySelector("textarea")?.focus();

const QUESTION: Record<EntryKind, string> = {
  note: "Notiz",
  call: "Was wurde am Telefon besprochen?",
  meeting: "Was wurde besprochen?",
  email: "Worum ging es in der E-Mail?",
};

/** Write down a note, a call, a meeting or an e-mail. */
export function EntryForm({
  customerId,
  contacts,
}: {
  customerId: string;
  contacts: Pick<ContactView, "id" | "name">[];
}) {
  const { refreshing, refresh } = useRefresh();
  const [kind, setKind] = useState<EntryKind>("note");
  const [body, setBody] = useState("");
  // Null stands for today, also when the page stays open past midnight.
  const [day, setDay] = useState<string | null>(null);
  const [chosen, setChosen] = useState("");
  // Whoever was deleted in the meantime cannot be named any more.
  const contactId = contacts.some((one) => one.id === chosen) ? chosen : "";
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wrongDay, setWrongDay] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const busy = sending || refreshing;
  const ready = !busy && Boolean(body.trim());
  const written = kind === "note" ? null : day;

  const write = async () => {
    if (!ready) return;
    if (written === "") return setWrongDay("Wähl den Tag, an dem es war.");
    setSending(true);
    setError(null);
    const answer = await teamRequest(
      `/api/teams/customers/${customerId}/entries`,
      "POST",
      {
        kind,
        body,
        happenedOn: written ?? today(),
        contactId: (kind === "note" ? "" : contactId) || null,
      },
    );
    setSending(false);
    if (!answer.ok) return setError(answer.message);
    refresh(() => {
      setBody("");
      setDay(null);
      setChosen("");
      setNote("Steht im Verlauf.");
    });
  };

  return (
    <form
      id={FORM}
      className="team-comment-form"
      aria-label="Neuer Eintrag"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void write();
      }}
    >
      <fieldset className="fieldset">
        <legend className="sr-only">Art des Eintrags</legend>
        <div className="segmented customer-choice">
          {ENTRY_KINDS.map((one) => (
            <label key={one}>
              <input
                type="radio"
                name="entry-kind"
                checked={kind === one}
                onChange={() => setKind(one)}
              />
              {ENTRY_LABEL[one]}
            </label>
          ))}
        </div>
      </fieldset>
      <TextArea
        label={QUESTION[kind]}
        rows={3}
        maxLength={CUSTOMER_LIMITS.entry}
        readOnly={busy}
        value={body}
        error={error}
        onChange={(text) => {
          setBody(text);
          setNote("");
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey))
            return;
          event.preventDefault();
          void write();
        }}
      />
      {kind === "note" ? null : (
        <div className="team-fields">
          <TextField
            label="Wann"
            type="date"
            max={today()}
            value={day ?? today()}
            error={wrongDay}
            onChange={(day) => {
              setDay(day);
              setWrongDay(null);
            }}
          />
          {contacts.length ? (
            <Field label="Mit wem (freiwillig)">
              {(props) => (
                <select
                  {...props}
                  className="select"
                  value={contactId}
                  onChange={(event) => setChosen(event.target.value)}
                >
                  <option value="">Ohne Angabe</option>
                  {contacts.map((one) => (
                    <option key={one.id} value={one.id}>
                      {one.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          ) : null}
        </div>
      )}
      <div className="row row-wrap">
        <Button type="submit" size="sm" disabled={!ready}>
          Eintragen
        </Button>
        <span className="team-note" role="status">
          {note}
        </span>
      </div>
    </form>
  );
}
