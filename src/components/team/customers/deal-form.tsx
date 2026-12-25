"use client";

import { useState, type ReactNode } from "react";
import {
  CUSTOMER_LIMITS,
  DEAL_PHASES,
  PHASE_LABEL,
  type ContactView,
  type DealPhase,
  type DealView,
} from "@/lib/teams/customer-types";
import { amountText, centsOf } from "@/lib/teams/customer-values";
import { singleLine } from "@/lib/teams/plain-text";
import { Button } from "../../ui/button";
import { Field } from "../../ui/field";
import { teamRequest } from "../request";
import { useTaskNote } from "../task-notes";
import { useRefresh } from "../use-refresh";
import { OwnerSelect, type Team } from "./customer-selects";
import { TextField } from "./text-field";
import { useTexts } from "./use-texts";
import { customerHref } from "./views";

type Person = Pick<ContactView, "id" | "name">;

const NO_AMOUNT =
  "Schreib den Betrag wie 12.500 oder 12.500,50, höchstens eine Milliarde.";

/** Further away nobody expects anything; it is a slip like the year 0202. */
const FIRST_DAY = "2000-01-01";
const LAST_DAY = "2099-12-31";

/** A deal's fields, for a new one and for one that is changed. */
export function DealForm({
  team,
  customerId,
  contacts,
  deal: given,
  before,
  after,
  onDone,
}: {
  team: Team;
  /** Whose deal it is; null until somebody is chosen. */
  customerId: string | null;
  contacts: Person[];
  /** The deal to change; none for a new one. */
  deal?: DealView;
  /** What is asked first, on the page of all deals: whose it is. */
  before?: ReactNode;
  /** What else can be done with the deal. */
  after?: ReactNode;
  onDone: () => void;
}) {
  const note = useTaskNote();
  const { refreshing, refresh } = useRefresh();
  // As the form began with it: see useTexts.
  const [deal] = useState(given);
  const { form, values, accept, changed, field } = useTexts({
    title: deal?.title ?? "",
    amount: amountText(deal?.amountCents ?? null),
    expectedOn: deal?.expectedOn ?? "",
  });
  const [phase, setPhase] = useState<DealPhase>("new");
  const [ownerId, setOwnerId] = useState(deal ? deal.ownerId : team.me);
  const [contactId, setContactId] = useState(deal?.contactId ?? null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = sending || refreshing;

  const save = async () => {
    const amountCents = values.amount.trim() ? centsOf(values.amount) : null;
    const right = accept({
      ...(singleLine(values.title)
        ? {}
        : { title: "Der Vorgang braucht einen Titel." }),
      ...(values.amount.trim() && amountCents === null
        ? { amount: NO_AMOUNT }
        : {}),
      ...(values.expectedOn &&
      (values.expectedOn < FIRST_DAY || values.expectedOn > LAST_DAY)
        ? { expectedOn: "Prüf das Jahr, das kann nicht stimmen." }
        : {}),
    });
    if (!customerId) return setError("Wähl zuerst den Kunden.");
    if (!right) return;
    const all = {
      title: values.title,
      amountCents,
      expectedOn: values.expectedOn || null,
    };
    let answer;
    let created: string | undefined;
    if (deal) {
      // Only what is different: the history names every changed part.
      const typed = changed();
      const change = {
        ...(typed.title === undefined ? {} : { title: all.title }),
        ...(typed.amount === undefined ? {} : { amountCents }),
        ...(typed.expectedOn === undefined
          ? {}
          : { expectedOn: all.expectedOn }),
        ...(ownerId === deal.ownerId ? {} : { ownerId }),
        ...(contactId === deal.contactId ? {} : { contactId }),
      };
      if (!Object.keys(change).length) return onDone();
      setSending(true);
      setError(null);
      answer = await teamRequest(
        `/api/teams/deals/${deal.id}`,
        "PATCH",
        change,
      );
    } else {
      setSending(true);
      setError(null);
      answer = await teamRequest<{ deal: { id: string } }>(
        `/api/teams/customers/${customerId}/deals`,
        "POST",
        { ...all, phase, ownerId, contactId },
      );
      if (answer.ok) created = answer.body.deal.id;
    }
    setSending(false);
    if (!answer.ok) return setError(answer.message);
    refresh(() => {
      if (!deal)
        note({
          text: `„${singleLine(values.title)}“ ist angelegt.`,
          // From the page of all deals there is a way to the customer's.
          href: before ? customerHref(customerId, created) : undefined,
        });
      onDone();
    });
  };

  return (
    <form
      ref={form}
      className="team-form team-form-boxed"
      aria-label={deal ? `„${deal.title}“ bearbeiten` : "Neuer Vorgang"}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      {before}
      <TextField
        label="Titel"
        autoFocus={!before}
        hint={
          deal ? undefined : "Worum geht es? Zum Beispiel: Esstisch aus Eiche"
        }
        maxLength={CUSTOMER_LIMITS.dealTitle}
        {...field("title")}
      />
      <div className="team-fields">
        <TextField
          label="Betrag in Euro (freiwillig)"
          inputMode="decimal"
          maxLength={24}
          {...field("amount")}
        />
        <TextField
          label="Abschluss erwartet am (freiwillig)"
          type="date"
          min={FIRST_DAY}
          max={LAST_DAY}
          {...field("expectedOn")}
        />
        {deal ? null : (
          <Field label="Phase">
            {(props) => (
              <select
                {...props}
                className="select"
                value={phase}
                onChange={(event) => setPhase(event.target.value as DealPhase)}
              >
                {DEAL_PHASES.filter((one) => one !== "lost").map((one) => (
                  <option key={one} value={one}>
                    {PHASE_LABEL[one]}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        <OwnerSelect team={team} value={ownerId} onChange={setOwnerId} />
        {contacts.length ? (
          <Field label="Kontakt (freiwillig)">
            {(props) => (
              <select
                {...props}
                className="select"
                value={contactId ?? ""}
                onChange={(event) => setContactId(event.target.value || null)}
              >
                <option value="">Keiner</option>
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
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="row row-wrap">
        <Button type="submit" variant="primary" disabled={busy}>
          {deal ? "Speichern" : "Vorgang anlegen"}
        </Button>
        <Button disabled={busy} onClick={onDone}>
          Abbrechen
        </Button>
      </div>
      {after}
    </form>
  );
}
