"use client";

import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  isClosed,
  type ContactView,
  type DealView,
} from "@/lib/teams/customer-types";
import { euroLabel } from "@/lib/teams/customer-values";
import { Button } from "../../ui/button";
import { DeleteButton } from "../delete-button";
import { useOpener } from "../use-opener";
import type { Team } from "./customer-selects";
import { DealDay } from "./deal-facts";
import { DealForm } from "./deal-form";
import { DealPhase } from "./deal-phase";

type Shown = {
  team: Team;
  contacts: Pick<ContactView, "id" | "name">[];
  mayWork: boolean;
  now: Date;
};

/** What is under way with a customer, and what was settled. */
export function DealList({
  customerId,
  deals,
  ...shown
}: Shown & { customerId: string; deals: DealView[] }) {
  const { team, contacts, mayWork } = shown;
  const [adding, setAdding] = useState(false);
  const opener = useOpener(adding);
  // The overview leads to a deal; one that is folded away has to be opened.
  const folded = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const named = document.getElementById(window.location.hash.slice(1));
    if (!folded.current || !named || !folded.current.contains(named)) return;
    folded.current.open = true;
    named.scrollIntoView();
  }, []);
  const open = deals.filter((deal) => !isClosed(deal.phase));
  const closed = deals.filter((deal) => isClosed(deal.phase));
  const rows = (some: DealView[]) => (
    <ul className="customer-deals">
      {some.map((deal) => (
        <DealRow key={deal.id} deal={deal} {...shown} />
      ))}
    </ul>
  );
  return (
    <section className="card settings-group" aria-labelledby="deals-heading">
      <h3 id="deals-heading" className="team-subheading" tabIndex={-1}>
        Vorgänge
      </h3>
      {open.length ? (
        rows(open)
      ) : adding ? null : (
        <p className="subtle">
          {closed.length
            ? "Gerade ist nichts offen."
            : "Noch keine. Ein Vorgang hält fest, worum es geht, was er wert ist und wie weit ihr seid."}
        </p>
      )}
      {adding ? (
        <DealForm
          team={team}
          customerId={customerId}
          contacts={contacts}
          onDone={() => setAdding(false)}
        />
      ) : mayWork ? (
        <div>
          <Button ref={opener} size="sm" onClick={() => setAdding(true)}>
            Neuer Vorgang
          </Button>
        </div>
      ) : null}
      {closed.length ? (
        <details ref={folded} className="disclosure">
          <summary>
            <ChevronRight className="chevron" size={14} aria-hidden="true" />
            Abgeschlossen ({closed.length})
          </summary>
          {rows(closed)}
        </details>
      ) : null}
    </section>
  );
}

function DealRow({
  deal,
  team,
  contacts,
  mayWork,
  now,
}: Shown & { deal: DealView }) {
  const [editing, setEditing] = useState(false);
  const opener = useOpener(editing);
  const { id, title, amountCents, ownerId, contactId } = deal;
  const remove = deal.deletable ? (
    <DeleteButton
      path={`/api/teams/deals/${id}`}
      label="Vorgang löschen"
      name={title}
      title={`„${title}“ löschen?`}
    >
      Im Verlauf verschwinden alle Einträge zu diesem Vorgang. Aufgaben dazu
      bleiben und hängen dann nur noch am Kunden. Das lässt sich nicht
      rückgängig machen. Ist nichts daraus geworden, setz ihn stattdessen auf
      „Verloren“.
    </DeleteButton>
  ) : null;
  // Someone named in the deal who left the team in the meantime has no name.
  const owner = team.members.find((one) => one.userId === ownerId)?.name;
  const contact = contacts.find((one) => one.id === contactId)?.name;
  return (
    <li id={`vorgang-${id}`} className="customer-deal">
      {editing ? (
        <DealForm
          team={team}
          customerId={deal.customerId}
          contacts={contacts}
          deal={deal}
          after={remove}
          onDone={() => setEditing(false)}
        />
      ) : (
        <>
          <div className="customer-head">
            <p className="item-title wrap-anywhere">{title}</p>
            {amountCents === null ? null : (
              <p className="deal-amount tabular">{euroLabel(amountCents)}</p>
            )}
          </div>
          <p className="item-meta team-task-meta">
            <DealDay deal={deal} now={now} />
            <span className="wrap-anywhere">
              {owner ? `Zuständig: ${owner}` : "Noch niemand zuständig"}
            </span>
            {contact ? (
              <span className="wrap-anywhere">Kontakt: {contact}</span>
            ) : null}
          </p>
          <div className="row row-wrap">
            <DealPhase deal={deal} mayWork={mayWork} />
            {mayWork ? (
              <Button
                ref={opener}
                size="sm"
                variant="ghost"
                aria-label={`Bearbeiten: ${title}`}
                onClick={() => setEditing(true)}
              >
                Bearbeiten
              </Button>
            ) : (
              remove
            )}
          </div>
        </>
      )}
    </li>
  );
}
