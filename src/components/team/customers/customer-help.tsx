"use client";

import { Check, Copy, FileText, Mail } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import {
  CUSTOMER_LIMITS,
  HELP_TOPIC,
  type ContactView,
} from "@/lib/teams/customer-types";
import { singleLine } from "@/lib/teams/plain-text";
import { today } from "@/lib/teams/words";
import { Button } from "../../ui/button";
import { Field } from "../../ui/field";
import { teamRequest } from "../request";
import { useOpener } from "../use-opener";
import { useRefresh } from "../use-refresh";
import { TextArea, TextField } from "./text-field";

type Kind = "summary" | "email";
type Contact = Pick<ContactView, "id" | "name">;

const WRITTEN: Record<Kind, { label: string; hint: string }> = {
  summary: {
    label: "Zusammenfassung",
    hint: "Von der KI geschrieben. Prüf die Angaben, bevor du dich darauf verlässt.",
  },
  email: {
    label: "Entwurf der E-Mail",
    hint: "Von der KI geschrieben. Prüf jede Angabe. Was in eckigen Klammern steht, fehlt noch.",
  },
};

/** Whether the person is still here, or went on elsewhere while waiting. */
function stillAt(heading: HTMLElement | null) {
  const at = document.activeElement;
  if (!at || at === document.body) return true;
  return Boolean(heading?.closest("section")?.contains(at));
}

/**
 * The AI reads what is written about the customer and drafts a text. It stays
 * on the screen until the person copies it or keeps it as a note.
 */
export function CustomerHelp({
  customerId,
  contacts,
}: {
  customerId: string;
  contacts: Contact[];
}) {
  const [asking, setAsking] = useState(false);
  const [topic, setTopic] = useState("");
  const [chosen, setChosen] = useState("");
  // Whoever was deleted in the meantime is nobody to write to.
  const contactId = contacts.some((one) => one.id === chosen) ? chosen : "";
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState<{ kind: Kind; text: string } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const opener = useOpener(asking);
  // Nobody waits any more: the work ends, and with it what it costs.
  const call = useRef<AbortController | null>(null);
  useEffect(() => () => call.current?.abort(), []);

  const write = async (kind: Kind) => {
    const current = new AbortController();
    call.current = current;
    setWorking(true);
    setError(null);
    setNote("");
    const answer = await teamRequest<{ text: string }>(
      `/api/teams/customers/${customerId}/help`,
      "POST",
      kind === "email"
        ? { kind, topic, contactId: contactId || null }
        : { kind },
      current.signal,
    );
    if (current.signal.aborted) return;
    setWorking(false);
    if (!answer.ok) {
      setError(answer.message);
      // The button that had the focus goes away.
      if (stillAt(heading.current)) heading.current?.focus();
      return;
    }
    setAsking(false);
    setResult({ kind, text: answer.body.text });
  };
  const stop = () => {
    call.current?.abort();
    setWorking(false);
    heading.current?.focus();
  };
  const close = (said: string) => {
    setResult(null);
    setNote(said);
    heading.current?.focus();
  };

  return (
    <section className="card settings-group" aria-labelledby="help-heading">
      <h3
        ref={heading}
        id="help-heading"
        className="team-subheading"
        tabIndex={-1}
      >
        Hilfe der KI
      </h3>
      {result ? (
        <Written
          key={result.kind}
          customerId={customerId}
          {...result}
          onChange={(text) => setResult({ ...result, text })}
          onDone={close}
          heading={heading}
        />
      ) : (
        <>
          <p className="subtle">
            Die KI liest, was hier steht, und schreibt dir einen Text. Dabei
            wird nichts verschickt und nichts gespeichert. Sie arbeitet mit
            deinem Kontingent oder mit deinem eigenen API-Schlüssel.
          </p>
          {asking ? (
            <EmailForm
              topic={topic}
              onTopic={setTopic}
              contacts={contacts}
              contactId={contactId}
              onContact={setChosen}
              working={working}
              error={error}
              onWrite={() => void write("email")}
              onCancel={() => {
                setAsking(false);
                setError(null);
              }}
              onStop={stop}
            />
          ) : working ? (
            <Working onStop={stop} />
          ) : (
            <div className="row row-wrap">
              <Button
                size="sm"
                icon={FileText}
                onClick={() => void write("summary")}
              >
                Zusammenfassen
              </Button>
              <Button
                ref={opener}
                size="sm"
                icon={Mail}
                onClick={() => {
                  setError(null);
                  setNote("");
                  setAsking(true);
                }}
              >
                E-Mail entwerfen
              </Button>
            </div>
          )}
          {error && !asking ? (
            <p className="field-error" role="alert">
              {error}
            </p>
          ) : null}
        </>
      )}
      <p className="team-note" role="status">
        {note}
      </p>
    </section>
  );
}

function Working({ onStop }: { onStop: () => void }) {
  return (
    <div className="row row-wrap">
      <p className="subtle" role="status">
        Die KI schreibt. Das dauert meist weniger als eine Minute.
      </p>
      <Button size="sm" autoFocus onClick={onStop}>
        Anhalten
      </Button>
    </div>
  );
}

function EmailForm({
  topic,
  onTopic,
  contacts,
  contactId,
  onContact,
  working,
  error,
  onWrite,
  onCancel,
  onStop,
}: {
  topic: string;
  onTopic: (topic: string) => void;
  contacts: Contact[];
  contactId: string;
  onContact: (id: string) => void;
  working: boolean;
  error: string | null;
  onWrite: () => void;
  onCancel: () => void;
  onStop: () => void;
}) {
  const [missing, setMissing] = useState(false);
  return (
    <form
      className="team-form team-form-boxed"
      aria-label="E-Mail entwerfen"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (working) return;
        if (singleLine(topic)) return onWrite();
        setMissing(true);
        event.currentTarget.querySelector("input")?.focus();
      }}
    >
      <TextField
        label="Worum geht es?"
        hint="Ein Satz genügt. Zum Beispiel: Wir brauchen noch die Maße der Nische."
        autoFocus
        maxLength={HELP_TOPIC}
        readOnly={working}
        value={topic}
        error={missing ? "Schreib einen Satz dazu." : null}
        onChange={(text) => {
          onTopic(text);
          setMissing(false);
        }}
      />
      {contacts.length ? (
        <Field label="An wen (freiwillig)">
          {(props) => (
            <select
              {...props}
              className="select"
              disabled={working}
              value={contactId}
              onChange={(event) => onContact(event.target.value)}
            >
              <option value="">Ohne Namen</option>
              {contacts.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      ) : null}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {working ? (
        <Working onStop={onStop} />
      ) : (
        <div className="row row-wrap">
          <Button type="submit" variant="primary" size="sm">
            Entwurf schreiben
          </Button>
          <Button size="sm" onClick={onCancel}>
            Abbrechen
          </Button>
        </div>
      )}
    </form>
  );
}

/** What the AI wrote: to be read, changed, copied, kept or thrown away. */
function Written({
  customerId,
  kind,
  text,
  onChange,
  onDone,
  heading,
}: {
  customerId: string;
  kind: Kind;
  text: string;
  onChange: (text: string) => void;
  /** Closes it, with what there is to say about that. */
  onDone: (said: string) => void;
  heading: RefObject<HTMLElement | null>;
}) {
  const { refreshing, refresh } = useRefresh();
  const box = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = sending || refreshing;
  const field = () => box.current?.querySelector("textarea");

  useEffect(() => {
    if (stillAt(heading.current)) field()?.focus();
  }, [heading]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("Kopiert.");
    } catch {
      field()?.select();
      setCopied("Kopieren ging nicht. Der Text ist markiert.");
    }
  };
  const keep = async () => {
    setSending(true);
    setError(null);
    const answer = await teamRequest(
      `/api/teams/customers/${customerId}/entries`,
      "POST",
      { kind: "note", body: text, happenedOn: today(), fromAi: true },
    );
    setSending(false);
    if (!answer.ok) return setError(answer.message);
    refresh(() => onDone("Steht als Notiz im Verlauf."));
  };

  return (
    <div ref={box} className="stack">
      <TextArea
        label={WRITTEN[kind].label}
        hint={WRITTEN[kind].hint}
        rows={14}
        maxLength={CUSTOMER_LIMITS.entry}
        readOnly={busy}
        value={text}
        error={error}
        onChange={(changed) => {
          onChange(changed);
          setCopied("");
        }}
      />
      <div className="row row-wrap">
        <Button
          size="sm"
          icon={copied === "Kopiert." ? Check : Copy}
          onClick={() => void copy()}
        >
          Kopieren
        </Button>
        <Button
          size="sm"
          disabled={busy || !text.trim()}
          onClick={() => void keep()}
        >
          Als Notiz ablegen
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => onDone("")}
        >
          Verwerfen
        </Button>
        <span className="team-note" role="status">
          {copied}
        </span>
      </div>
    </div>
  );
}
