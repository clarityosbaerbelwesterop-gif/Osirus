"use client";

import { FileUp } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { matchColumns, type FileField } from "@/lib/teams/customer-columns";
import {
  columnsProblem,
  MOST_LINES,
  readCustomers,
} from "@/lib/teams/customer-file";
import {
  CUSTOMER_STATE_LABEL,
  CUSTOMER_STATES,
  type CustomerState,
} from "@/lib/teams/customer-types";
import { Button, ButtonLink } from "../../ui/button";
import { Field } from "../../ui/field";
import { teamRequest } from "../request";
import { useOpener } from "../use-opener";
import { counted } from "./counted";
import { OwnerSelect, type Team } from "./customer-selects";
import { FileColumns } from "./file-columns";
import { FileOutcome, LineNotes } from "./file-outcome";
import { readFile, type ChosenFile } from "./read-file";
import { customersHref } from "./views";

type Plan = {
  columns: (FileField | null)[];
  /** For those the file says nothing about. */
  state: CustomerState | null;
  ownerId: string | null;
  /** Names this attempt: sent twice, it is taken in once. */
  key: string;
};
type Answer = { now: boolean; customers: number; contacts: number };

/** A list from somewhere else becomes customers of the team. */
export function FileImport({ team }: { team: Team }) {
  const [chosen, setChosen] = useState<ChosenFile | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<(Answer & { read: number }) | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const said = useRef<HTMLParagraphElement>(null);
  const opener = useOpener(chosen !== null || done !== null);

  useEffect(() => {
    if (done) said.current?.focus();
  }, [done]);

  const choose = async (picked: File) => {
    const read = await readFile(picked);
    const usable = !("problem" in read);
    setDone(null);
    setProblem(usable ? null : read.problem);
    setChosen(usable ? read : null);
  };
  const pick = () => picker.current?.click();

  return (
    <section className="card settings-group" aria-labelledby="import-heading">
      <h3 id="import-heading" className="team-subheading">
        Kunden aus einer Datei übernehmen
      </h3>
      <input
        ref={picker}
        type="file"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        accept=".csv,.txt,text/csv,text/plain"
        onChange={(event) => {
          const picked = event.target.files?.[0];
          if (picked) void choose(picked);
          // The same file again, after it was changed, is a new choice.
          event.target.value = "";
        }}
      />
      {done ? (
        <>
          <p ref={said} tabIndex={-1}>
            {outcome(done)}
          </p>
          <div className="row row-wrap">
            <ButtonLink
              variant="primary"
              href={customersHref({ mine: false, state: null })}
            >
              Zu den Kunden
            </ButtonLink>
            <Button onClick={pick}>Noch eine Datei</Button>
          </div>
        </>
      ) : chosen ? (
        <ChosenImport
          key={chosen.id}
          team={team}
          chosen={chosen}
          onPick={pick}
          onDone={(answer) => {
            setDone(answer);
            setChosen(null);
          }}
          onCancel={() => setChosen(null)}
        />
      ) : (
        <>
          <p className="subtle">
            Für eine Liste aus Excel oder einem anderen Programm. Speichere sie
            dort als CSV, mit den Spaltennamen in der ersten Zeile. Auf einmal
            gehen {MOST_LINES.toLocaleString("de-DE")} Zeilen.
          </p>
          <div>
            <Button ref={opener} variant="primary" icon={FileUp} onClick={pick}>
              Datei auswählen
            </Button>
          </div>
          {problem ? (
            <p className="field-error" role="alert">
              {problem}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

/** What a person wants to know afterwards: what is new, and what was there. */
function outcome({
  now,
  customers,
  contacts,
  read,
}: Answer & { read: number }) {
  const added =
    [
      customers ? counted(customers, "Kunde", "Kunden") : "",
      contacts ? counted(contacts, "Kontakt", "Kontakte") : "",
    ]
      .filter(Boolean)
      .join(" und ") +
    (customers + contacts === 1 ? " ist neu." : " sind neu.");
  if (!now) return "Diese Datei war schon übernommen. Es ist nichts doppelt.";
  const there = read - customers;
  return [
    customers + contacts
      ? `Übernommen: ${added}`
      : "Neue Kunden standen nicht in der Datei.",
    there
      ? `${counted(there, "Kunde war", "Kunden waren")} schon da und ${there === 1 ? "hat" : "haben"} nur bekommen, was fehlte.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function ChosenImport({
  team,
  chosen: { name, text, file },
  onPick,
  onDone,
  onCancel,
}: {
  team: Team;
  chosen: ChosenFile;
  onPick: () => void;
  onDone: (answer: Answer & { read: number }) => void;
  onCancel: () => void;
}) {
  const router = useRouter();
  const [plan, setPlan] = useState<Plan>(() => ({
    columns: matchColumns(
      file.header,
      file.rows.map((row) => row.cells),
    ),
    state: null,
    ownerId: null,
    key: crypto.randomUUID(),
  }));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stateless, setStateless] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => heading.current?.focus(), []);

  const change = (part: Partial<Plan>) => {
    // What is sent from here on is something else than before.
    setPlan({ ...plan, ...part, key: crypto.randomUUID() });
    setError(null);
    setStateless(false);
  };
  const { columns } = plan;
  const problem = columnsProblem(columns);
  const { customers, errors, hints } = useMemo(
    () =>
      problem
        ? { customers: [], errors: [], hints: [] }
        : readCustomers(file, columns),
    [file, columns, problem],
  );
  const asksState = customers.some((customer) => !customer.state);

  const send = async () => {
    if (sending) return;
    if (asksState && !plan.state) {
      setStateless(true);
      form.current?.querySelector<HTMLElement>("[data-state]")?.focus();
      return;
    }
    setSending(true);
    setError(null);
    const answer = await teamRequest<Answer>(
      "/api/teams/customers/import",
      "POST",
      { ...plan, text },
    );
    setSending(false);
    if (!answer.ok) return setError(answer.message);
    onDone({ ...answer.body, read: customers.length });
    // The lists that were looked at before must not come back as they were.
    router.refresh();
  };

  return (
    <form
      ref={form}
      className="file-import"
      aria-label={`Datei ${name}`}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <div className="row row-wrap">
        <p className="file-name">
          <strong>{name}</strong>{" "}
          <span className="subtle">
            {counted(file.rows.length, "Zeile", "Zeilen")}
          </span>
        </p>
        <Button size="sm" icon={FileUp} disabled={sending} onClick={onPick}>
          Andere Datei
        </Button>
      </div>

      <h4 ref={heading} className="field-label" tabIndex={-1}>
        Was steht in welcher Spalte?
      </h4>
      <p className="subtle">
        Daneben siehst du je ein Beispiel. „Notiz“ geht für mehrere Spalten.
      </p>
      <FileColumns
        file={file}
        columns={columns}
        disabled={sending}
        onChange={(columns) => change({ columns })}
      />

      {problem ? (
        <p className="field-error" role="alert">
          {problem}
        </p>
      ) : errors.length ? (
        <div className="notice notice-danger file-problem" role="alert">
          <p>
            {errors.length === 1
              ? "Eine Stelle passt noch nicht."
              : `${errors.length.toLocaleString("de-DE")} Stellen passen noch nicht.`}{" "}
            Ändere das in der Datei und wähl sie neu aus, oder lass die Spalte
            weg. Vorher wird nichts übernommen.
          </p>
          <LineNotes notes={errors} />
        </div>
      ) : (
        <>
          <h4 className="field-label">Das kommt dabei heraus</h4>
          <FileOutcome customers={customers} />
          {hints.length ? (
            <details className="disclosure">
              <summary>
                {counted(
                  hints.length,
                  "Angabe widerspricht sich",
                  "Angaben widersprechen sich",
                )}
              </summary>
              <LineNotes notes={hints} />
            </details>
          ) : null}
          <div className="team-fields">
            {asksState ? (
              <Field
                label="Stand der neuen Kunden"
                error={stateless ? "Wähl aus, was sie für euch sind." : null}
              >
                {(props) => (
                  <select
                    {...props}
                    data-state
                    className="select"
                    disabled={sending}
                    value={plan.state ?? ""}
                    onChange={(event) =>
                      change({
                        state:
                          CUSTOMER_STATES.find(
                            (one) => one === event.target.value,
                          ) ?? null,
                      })
                    }
                  >
                    <option value="">Bitte wählen</option>
                    {CUSTOMER_STATES.map((one) => (
                      <option key={one} value={one}>
                        {CUSTOMER_STATE_LABEL[one]}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            ) : null}
            <OwnerSelect
              team={team}
              label="Zuständig für die neuen Kunden"
              disabled={sending}
              value={plan.ownerId}
              onChange={(ownerId) => change({ ownerId })}
            />
          </div>
          {error ? (
            <p className="field-error" role="alert">
              {error}
            </p>
          ) : null}
        </>
      )}
      <div className="row row-wrap">
        {problem || errors.length ? null : (
          <Button type="submit" variant="primary" disabled={sending}>
            {customers.length.toLocaleString("de-DE")} Kunden übernehmen
          </Button>
        )}
        <Button disabled={sending} onClick={onCancel}>
          Abbrechen
        </Button>
        <span className="subtle" role="status">
          {sending ? "Die Kunden werden übernommen." : ""}
        </span>
      </div>
    </form>
  );
}
