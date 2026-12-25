"use client";

import { Handshake, Plus } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import {
  DEAL_PHASES,
  LISTED_DEALS,
  PHASE_LABEL,
  isClosed,
  type DealPhase as Phase,
  type DealView,
  type PhaseTotal,
  type PhaseTotals,
} from "@/lib/teams/customer-types";
import { euroLabel } from "@/lib/teams/customer-values";
import { Button } from "../../ui/button";
import { cx } from "../../ui/cx";
import { EmptyState } from "../../ui/empty-state";
import { teamRequest } from "../request";
import { TaskNotes } from "../task-notes";
import { useOpener } from "../use-opener";
import { CustomerBar } from "./customer-bar";
import { CustomerPicker, type Picked } from "./customer-picker";
import type { Team } from "./customer-selects";
import { DealDay } from "./deal-facts";
import { DealForm } from "./deal-form";
import { DealPhase } from "./deal-phase";
import { Person } from "./person";
import { customerHref, dealsHref } from "./views";

type Shown = { team: Team; mine: boolean; mayWork: boolean; now: Date };

const dealCount = (count: number) =>
  count === 1 ? "1 Vorgang" : `${count.toLocaleString("de-DE")} Vorgänge`;

/** Every deal by its phase: side by side, on a phone one phase at a time. */
export function DealBoard({
  deals,
  totals,
  others,
  ...shown
}: Shown & {
  /** The first of every phase. */
  deals: DealView[];
  totals: PhaseTotals;
  /** The team has deals, though none are shown. */
  others: boolean;
}) {
  const { team, mine, mayWork } = shown;
  const [adding, setAdding] = useState(false);
  const opener = useOpener(adding);
  const [phase, setPhase] = useState<Phase>(
    () => DEAL_PHASES.find((one) => totals[one].count) ?? "new",
  );
  const phaseId = useId();
  const open = DEAL_PHASES.filter((one) => !isClosed(one)).reduce(
    (sum, one) => ({
      count: sum.count + totals[one].count,
      cents: sum.cents + totals[one].cents,
    }),
    { count: 0, cents: 0 },
  );
  const none = DEAL_PHASES.every((one) => !totals[one].count);

  const add = (label: string) => (
    <Button
      ref={opener}
      variant="primary"
      icon={Plus}
      onClick={() => setAdding(true)}
    >
      {label}
    </Button>
  );
  const form = adding ? (
    <NewDeal team={team} onDone={() => setAdding(false)} />
  ) : null;

  return (
    <section
      className="team-tasks team-customers"
      aria-labelledby="deals-heading"
    >
      <h2 id="deals-heading" className="sr-only">
        Vorgänge
      </h2>
      <TaskNotes>
        <CustomerBar part="deals" mine={mine} to={dealsHref} />
        {none ? (
          (form ?? (
            <div className="card">
              {mine && others ? (
                <EmptyState
                  icon={Handshake}
                  title="Du hast keine Vorgänge"
                  action={
                    <Link
                      className="btn btn-secondary btn-sm"
                      href={dealsHref(false)}
                      scroll={false}
                    >
                      Alle Vorgänge ansehen
                    </Link>
                  }
                >
                  Hier stehen die Vorgänge, um die du dich kümmerst.
                </EmptyState>
              ) : (
                <EmptyState
                  icon={Handshake}
                  title="Noch keine Vorgänge"
                  action={mayWork ? add("Ersten Vorgang anlegen") : undefined}
                >
                  Ein Vorgang ist eine Verkaufschance oder ein Auftrag: worum es
                  geht, was er wert ist und wie weit ihr seid.
                </EmptyState>
              )}
            </div>
          ))
        ) : (
          <>
            {form ?? (mayWork ? <div>{add("Neuer Vorgang")}</div> : null)}
            <div className="deals">
              <div className="deal-choice">
                <label className="field-label" htmlFor={phaseId}>
                  Phase
                </label>
                <select
                  id={phaseId}
                  className="select"
                  value={phase}
                  onChange={(event) => setPhase(event.target.value as Phase)}
                >
                  {DEAL_PHASES.map((one) => (
                    <option key={one} value={one}>
                      {PHASE_LABEL[one]} ({totals[one].count})
                    </option>
                  ))}
                </select>
              </div>
              {open.count ? (
                <p className="subtle tabular">
                  Offen: {dealCount(open.count)}
                  {open.cents ? `, zusammen ${euroLabel(open.cents)}` : ""}
                </p>
              ) : null}
              <div className="deal-board">
                {DEAL_PHASES.map((one) => (
                  <Column
                    key={one}
                    phase={one}
                    chosen={one === phase}
                    first={deals}
                    total={totals[one]}
                    {...shown}
                  />
                ))}
              </div>
            </div>
          </>
        )}
      </TaskNotes>
    </section>
  );
}

function Column({
  phase,
  chosen,
  first,
  total,
  team,
  mine,
  mayWork,
  now,
}: Shown & {
  phase: Phase;
  /** The one a phone shows. */
  chosen: boolean;
  first: DealView[];
  total: PhaseTotal;
}) {
  const headingId = useId();
  const [limit, setLimit] = useState(LISTED_DEALS);
  const [more, setMore] = useState<DealView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // More than the page brings along: read again from the first on, also when
  // the page has changed, so that a deal that moved is not shown twice.
  useEffect(() => {
    if (limit === LISTED_DEALS) return;
    let current = true;
    void teamRequest<{ deals: DealView[] }>(
      `/api/teams/deals?phase=${phase}&limit=${limit}${mine ? "&mine=1" : ""}`,
      "GET",
    ).then((answer) => {
      if (!current) return;
      if (answer.ok) setMore(answer.body.deals);
      setError(answer.ok ? null : answer.message);
    });
    return () => {
      current = false;
    };
  }, [phase, mine, limit, first]);
  const deals = more ?? first.filter((deal) => deal.phase === phase);

  return (
    <section
      className={cx("deal-column", !chosen && "deal-column-aside")}
      aria-labelledby={headingId}
    >
      <header className="deal-column-head">
        <h3 id={headingId} className="team-subheading">
          {PHASE_LABEL[phase]}{" "}
          <span className="team-count tabular">
            {total.count.toLocaleString("de-DE")}
          </span>
        </h3>
        <p className="subtle tabular">{euroLabel(total.cents)}</p>
      </header>
      <div className="deal-column-body">
        {deals.length ? (
          <ul className="deal-cards">
            {deals.map((deal) => (
              <DealCard
                key={deal.id}
                deal={deal}
                owner={
                  mine
                    ? undefined
                    : (team.members.find((one) => one.userId === deal.ownerId)
                        ?.name ?? null)
                }
                mayWork={mayWork}
                now={now}
              />
            ))}
          </ul>
        ) : (
          <p className="subtle deal-none">Keine</p>
        )}
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
        {deals.length < total.count && limit < MOST_DEALS ? (
          <Button
            size="sm"
            onClick={() => setLimit((now) => Math.min(now * 2, MOST_DEALS))}
          >
            Weitere laden
          </Button>
        ) : null}
      </div>
    </section>
  );
}

/** The most the route gives at once. */
const MOST_DEALS = 500;

function DealCard({
  deal,
  owner,
  mayWork,
  now,
}: {
  deal: DealView;
  /** Whose it is; undefined when all of them are the reader's own. */
  owner: string | null | undefined;
  mayWork: boolean;
  now: Date;
}) {
  return (
    <li className="deal-card team-task">
      <p className="item-title wrap-anywhere">
        <Link
          className="team-task-link"
          href={customerHref(deal.customerId, deal.id)}
        >
          {deal.title}
        </Link>
      </p>
      <p className="muted wrap-anywhere">{deal.customerName}</p>
      {deal.amountCents === null ? null : (
        <p className="deal-amount tabular">{euroLabel(deal.amountCents)}</p>
      )}
      <p className="item-meta deal-day">
        <DealDay deal={deal} now={now} />
      </p>
      {owner === undefined ? null : <Person name={owner} />}
      <DealPhase deal={deal} mayWork={mayWork} />
    </li>
  );
}

function NewDeal({ team, onDone }: { team: Team; onDone: () => void }) {
  const [customer, setCustomer] = useState<Picked | null>(null);
  return (
    <DealForm
      team={team}
      customerId={customer?.id ?? null}
      contacts={[]}
      before={<CustomerPicker value={customer} onChange={setCustomer} />}
      onDone={onDone}
    />
  );
}
