import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import type {
  ContactView,
  CustomerView,
  DealView,
  HistoryPage,
} from "@/lib/teams/customer-types";
import type { AbsenceView, TaskView } from "@/lib/teams/task-types";
import {
  canManage,
  canWork,
  type MemberView,
  type TeamView,
} from "@/lib/teams/types";
import { whenLabel } from "@/lib/teams/words";
import { DeleteButton } from "../delete-button";
import { NewTask } from "../new-task";
import { TaskRow } from "../task-board";
import { TaskNotes } from "../task-notes";
import { ContactList } from "./contact-list";
import { CustomerDetails } from "./customer-details";
import { CustomerFields } from "./customer-fields";
import { CustomerHelp } from "./customer-help";
import { CustomerHistory } from "./customer-history";
import { DealList } from "./deal-list";
import { EntryForm } from "./entry-form";
import { customersHref } from "./views";

/** One customer: who they are, what is under way and what has happened. */
export function CustomerPage({
  team,
  members,
  absences,
  customer,
  contacts,
  deals,
  tasks,
  history,
  now = new Date(),
}: {
  team: TeamView;
  members: MemberView[];
  absences: AbsenceView[];
  customer: CustomerView;
  contacts: ContactView[];
  deals: DealView[];
  /** What is still to do for them. */
  tasks: TaskView[];
  history: HistoryPage;
  now?: Date;
}) {
  const mayWork = canWork(team);
  const me = team.me.userId;
  const people = { me, members, absences };
  const back = customersHref({ mine: false, state: null });
  const company = customer.kind === "company";
  return (
    <div className="team-tasks team-customers">
      <p>
        <Link className="team-back" href={back}>
          <ArrowLeft size={14} aria-hidden="true" />
          Zu den Kunden
        </Link>
      </p>
      <TaskNotes>
        <div className="team-task-page customer-page">
          <section
            className="card settings-group"
            aria-labelledby="customer-heading"
          >
            <CustomerDetails customer={customer} mayWork={mayWork} />
          </section>
          <div className="team-task-side customer-side">
            <section
              className="card settings-group"
              aria-label="Stand und Zuständigkeit"
            >
              <CustomerFields
                team={people}
                customer={customer}
                mayWork={mayWork}
              />
              <dl className="team-facts">
                <div>
                  <dt>Angelegt</dt>
                  <dd>{whenLabel(customer.createdAt, now)}</dd>
                </div>
              </dl>
              {customer.deletable ? (
                <DeleteButton
                  path={`/api/teams/customers/${customer.id}`}
                  label={company ? "Firma löschen" : "Diesen Kunden löschen"}
                  title={`„${customer.name}“ löschen?`}
                  next={back}
                >
                  {goesAlong(customer, contacts.length, deals.length)}
                </DeleteButton>
              ) : null}
            </section>
            {company ? (
              <ContactList
                customerId={customer.id}
                contacts={contacts}
                mayWork={mayWork}
              />
            ) : null}
          </div>
          <div className="customer-main">
            <DealList
              team={people}
              customerId={customer.id}
              contacts={contacts}
              deals={deals}
              mayWork={mayWork}
              now={now}
            />
            <section
              className="card settings-group"
              aria-labelledby="tasks-heading"
            >
              <h3 id="tasks-heading" className="team-subheading">
                Offene Aufgaben
              </h3>
              {tasks.length ? (
                <ul className="item-list">
                  {tasks.map((task) => (
                    <TaskRow
                      key={task.id}
                      // Whose customer it is goes without saying here.
                      task={{ ...task, customer: null }}
                      mayWork={mayWork}
                      assignee={{
                        name:
                          members.find((one) => one.userId === task.assigneeId)
                            ?.name ?? null,
                        away: absences.some(
                          (one) => one.userId === task.assigneeId,
                        ),
                      }}
                      now={now}
                    />
                  ))}
                </ul>
              ) : (
                <p className="subtle">Gerade ist nichts zu tun.</p>
              )}
              {mayWork ? (
                <NewTask
                  me={me}
                  members={members}
                  absences={absences}
                  forMe
                  about={{
                    customerId: customer.id,
                    // The work goes on when a deal is won, not when it is lost.
                    deals: deals.filter((deal) => deal.phase !== "lost"),
                  }}
                />
              ) : null}
            </section>
            {mayWork ? (
              <CustomerHelp customerId={customer.id} contacts={contacts} />
            ) : null}
            <section
              className="card settings-group"
              aria-labelledby="history-heading"
            >
              <h3
                id="history-heading"
                className="team-subheading"
                tabIndex={-1}
              >
                Verlauf
              </h3>
              {mayWork ? (
                <EntryForm customerId={customer.id} contacts={contacts} />
              ) : null}
              <CustomerHistory
                customerId={customer.id}
                kind={customer.kind}
                first={history}
                me={me}
                manages={canManage(team.me.role)}
                now={now}
              />
            </section>
          </div>
        </div>
      </TaskNotes>
    </div>
  );
}

const some = (count: number, one: string, many: string) =>
  count ? [count === 1 ? one : `${count}\u00a0${many}`] : [];

/** What disappears with a customer, and what does not. */
function goesAlong(
  { entries, tasks }: CustomerView,
  contacts: number,
  deals: number,
) {
  const along = [
    ...some(contacts, "ein Kontakt", "Kontakte"),
    ...some(deals, "ein Vorgang", "Vorgänge"),
    ...some(entries, "ein Eintrag", "Einträge"),
  ];
  return [
    along.length
      ? `Mitgelöscht wird alles, was dazu gehört: ${along.join(", ")} und der ganze Verlauf.`
      : "Der Verlauf wird mitgelöscht.",
    tasks
      ? `${tasks === 1 ? "Eine Aufgabe bleibt" : `${tasks} Aufgaben bleiben`} erhalten, nur ohne den Kunden. Steht der Name in ihrem Text, lösch ihn dort selbst.`
      : "",
    "Das lässt sich nicht rückgängig machen.",
  ]
    .filter(Boolean)
    .join(" ");
}
