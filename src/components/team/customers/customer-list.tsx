"use client";

import { ArrowDownUp, Building2, Plus, Search, SearchX, X } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useId,
  useOptimistic,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import {
  CUSTOMER_STATES,
  type CustomerCounts,
  type CustomerState,
} from "@/lib/teams/customer-types";
import { Button, ButtonLink } from "../../ui/button";
import { EmptyState } from "../../ui/empty-state";
import { useOpener } from "../use-opener";
import { CustomerBar } from "./customer-bar";
import { CustomerRow } from "./customer-row";
import type { Team } from "./customer-selects";
import { NewCustomer } from "./new-customer";
import {
  hashOf,
  useCustomerPages,
  type CustomerPage,
} from "./use-customer-pages";
import { customersHref, FILES_HREF, type CustomerListView } from "./views";

const STATE_NAME: Record<CustomerState, string> = {
  lead: "Interessenten",
  customer: "Kunden",
  former: "Ehemalige",
};

const EVERYONE: CustomerListView = { mine: false, state: null };
const number = (count: number) => count.toLocaleString("de-DE");
const total = (counts: CustomerCounts) =>
  CUSTOMER_STATES.reduce((sum, state) => sum + counts[state], 0);

/** The team's customers: searching, choosing which, and adding one. */
export function CustomerList({
  team,
  first,
  counts,
  view,
  mayWork,
  manages,
}: {
  team: Team;
  /** The first page, as the server has it. */
  first: CustomerPage;
  counts: { all: CustomerCounts; mine: CustomerCounts };
  view: CustomerListView;
  mayWork: boolean;
  /** Lead and admins take whole lists in and out. */
  manages: boolean;
}) {
  const pages = useCustomerPages(view, first);
  const [adding, setAdding] = useState(false);
  const opener = useOpener(adding);
  const list = useRef<HTMLUListElement>(null);
  const hash = hashOf(pages.text);
  const everyone = total(counts.all);

  // What was loaded is read on from its first customer.
  const [reached, setReached] = useState<{ id: string | null }>({ id: null });
  useEffect(() => {
    if (reached.id)
      list.current
        ?.querySelector<HTMLElement>(`a[href$="${reached.id}"]`)
        ?.focus();
  }, [reached]);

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
    <NewCustomer
      team={team}
      state={view.state ?? "lead"}
      onCancel={() => setAdding(false)}
    />
  ) : null;

  if (!everyone)
    return (
      <Frame>
        <CustomerBar
          part="customers"
          mine={view.mine}
          to={(mine) => customersHref({ ...view, mine })}
        />
        {form ?? (
          <div className="card">
            <EmptyState
              icon={Building2}
              title="Noch keine Kunden"
              action={mayWork ? add("Ersten Kunden anlegen") : undefined}
            >
              Hier sammelt dein Team Firmen und Privatkunden: wer dort der
              Kontakt ist, worum es gerade geht und was zuletzt besprochen
              wurde.
            </EmptyState>
          </div>
        )}
        {manages && mayWork && !adding ? (
          <p className="subtle customer-files">
            Du hast schon eine Liste?{" "}
            <Link href={FILES_HREF}>Aus einer Datei übernehmen</Link>
          </p>
        ) : null}
      </Frame>
    );

  return (
    <Frame>
      <CustomerBar
        part="customers"
        mine={view.mine}
        to={(mine) => customersHref({ ...view, mine }) + hash}
        counts={{ all: everyone, mine: total(counts.mine) }}
      />
      {form ??
        (mayWork || manages ? (
          <div className="row row-wrap customer-actions">
            {mayWork ? add("Neuer Kunde") : null}
            {manages ? (
              <ButtonLink variant="ghost" icon={ArrowDownUp} href={FILES_HREF}>
                Import und Export
              </ButtonLink>
            ) : null}
          </div>
        ) : null)}
      <div className="customer-find">
        <SearchField text={pages.text} onChange={pages.setText} />
        <StateFilter
          view={view}
          counts={view.mine ? counts.mine : counts.all}
          hash={hash}
        />
      </div>
      <p className="subtle customer-found" role="status">
        {found(pages)}
      </p>
      {pages.error ? (
        <div className="notice notice-danger customer-failed" role="alert">
          <p>{pages.error}</p>
          <Button size="sm" onClick={pages.askAgain}>
            Noch einmal suchen
          </Button>
        </div>
      ) : pages.customers.length ? (
        <ul
          ref={list}
          className="item-list customer-rows"
          aria-label="Kunden"
          aria-busy={pages.asking}
        >
          {pages.customers.map((customer) => (
            <CustomerRow
              key={customer.id}
              customer={customer}
              owner={
                view.mine
                  ? null
                  : {
                      name:
                        team.members.find(
                          (one) => one.userId === customer.ownerId,
                        )?.name ?? null,
                    }
              }
            />
          ))}
        </ul>
      ) : pages.asking ? null : (
        <NobodyHere view={view} search={pages.search} hash={hash} />
      )}
      {pages.moreError ? (
        <p className="field-error" role="alert">
          {pages.moreError}
        </p>
      ) : null}
      {pages.more && !pages.error ? (
        <div>
          <Button
            disabled={pages.loading}
            onClick={() =>
              void pages.loadMore().then((id) => setReached({ id }))
            }
          >
            Weitere laden
          </Button>
        </div>
      ) : null}
    </Frame>
  );
}

const Frame = ({ children }: { children: ReactNode }) => (
  <section
    className="team-tasks team-customers"
    aria-labelledby="customers-heading"
  >
    <h2 id="customers-heading" className="sr-only">
      Kunden
    </h2>
    {children}
  </section>
);

/** How far the search got, also said to whoever does not see the list. */
function found({
  search,
  asking,
  error,
  customers,
  more,
}: ReturnType<typeof useCustomerPages>) {
  if (!search || error) return "";
  if (asking) return "Suche läuft.";
  if (more) return `Die ersten ${number(customers.length)} Treffer`;
  return customers.length === 1
    ? "1 Treffer"
    : customers.length
      ? `${number(customers.length)} Treffer`
      : "";
}

function SearchField({
  text,
  onChange,
}: {
  text: string;
  onChange: (text: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="customer-search">
      <Search size={16} aria-hidden="true" />
      <input
        ref={input}
        type="search"
        className="input"
        aria-label="Kunden suchen"
        placeholder="Name, Kontakt oder E-Mail"
        autoComplete="off"
        spellCheck={false}
        maxLength={160}
        value={text}
        onChange={(event) => onChange(event.target.value)}
      />
      {text ? (
        <button
          type="button"
          className="icon-btn"
          aria-label="Suche leeren"
          onClick={() => {
            onChange("");
            input.current?.focus();
          }}
        >
          <X size={16} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

function StateFilter({
  view,
  counts,
  hash,
}: {
  view: CustomerListView;
  counts: CustomerCounts;
  hash: string;
}) {
  const id = useId();
  const router = useRouter();
  const [, start] = useTransition();
  // The choice is shown at once, not when the list has arrived.
  const [shown, show] = useOptimistic(view.state);
  return (
    <div className="customer-filter">
      <label className="sr-only" htmlFor={id}>
        Stand
      </label>
      <select
        id={id}
        className="select"
        value={shown ?? ""}
        onChange={(event) => {
          const state =
            CUSTOMER_STATES.find((one) => one === event.target.value) ?? null;
          start(() => {
            show(state);
            router.push((customersHref({ ...view, state }) + hash) as Route, {
              scroll: false,
            });
          });
        }}
      >
        <option value="">Jeder Stand ({number(total(counts))})</option>
        {CUSTOMER_STATES.map((state) => (
          <option key={state} value={state}>
            {STATE_NAME[state]} ({number(counts[state])})
          </option>
        ))}
      </select>
    </div>
  );
}

/** Nobody fits what was asked, though the team has customers. */
function NobodyHere({
  view,
  search,
  hash,
}: {
  view: CustomerListView;
  search: string;
  hash: string;
}) {
  const narrowed = view.mine || view.state !== null;
  const everywhere = narrowed ? (
    <Link
      className="btn btn-secondary btn-sm"
      href={(customersHref(EVERYONE) + hash) as Route}
      scroll={false}
    >
      {search ? "Unter allen Kunden suchen" : "Alle Kunden ansehen"}
    </Link>
  ) : undefined;
  return (
    <div className="card">
      {search ? (
        <EmptyState icon={SearchX} title="Nichts gefunden" action={everywhere}>
          {narrowed
            ? "In dieser Auswahl passt niemand zu deiner Suche."
            : "Prüf die Schreibweise, oder such nur nach einem Teil des Namens."}
        </EmptyState>
      ) : (
        <EmptyState
          icon={Building2}
          title={
            view.state === null
              ? "Du bist für niemanden zuständig"
              : "Niemand mit diesem Stand"
          }
          action={everywhere}
        >
          {view.mine
            ? "Hier stehen die Kunden, um die du dich kümmerst."
            : "Den Stand änderst du auf der Seite eines Kunden."}
        </EmptyState>
      )}
    </div>
  );
}
