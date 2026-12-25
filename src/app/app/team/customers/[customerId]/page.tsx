import { Building2 } from "lucide-react";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { cache } from "react";
import { CustomerPage } from "@/components/team/customers/customer-page";
import { customersHref } from "@/components/team/customers/views";
import { TeamFrame } from "@/components/team/team-frame";
import { EmptyState } from "@/components/ui/empty-state";
import { isUuid } from "@/lib/gateway/threads";
import { requireProductSession } from "@/lib/product/session";
import { listAbsences } from "@/lib/teams/absence";
import { listContacts } from "@/lib/teams/contacts";
import { customerHistory } from "@/lib/teams/customer-history";
import { loadCustomer } from "@/lib/teams/customers";
import { customerDeals } from "@/lib/teams/deals";
import { listMembers, teamOf } from "@/lib/teams/store";
import { listTasks } from "@/lib/teams/tasks";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ customerId: string }> };

/** The customer as the person may see them, once per request. */
const load = cache(async (customerId: string) => {
  const { identity } = await requireProductSession();
  const team = await teamOf(identity.userId);
  const customer =
    team && isUuid(customerId)
      ? await loadCustomer(identity.userId, team.id, customerId)
      : null;
  return { userId: identity.userId, team, customer };
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { customer } = await load((await params).customerId);
  return { title: customer?.name ?? "Kunde" };
}

export default async function TeamCustomerPage({ params }: Props) {
  const { userId, team, customer } = await load((await params).customerId);
  if (!team) redirect("/app/team" as Route);
  if (!customer)
    return (
      <TeamFrame team={team} current="customers">
        <div className="card">
          <EmptyState
            icon={Building2}
            title="Diesen Kunden gibt es nicht mehr"
            action={
              <Link
                className="btn btn-secondary btn-sm"
                href={customersHref({ mine: false, state: null })}
              >
                Zu den Kunden
              </Link>
            }
          >
            Er wurde gelöscht, oder er gehört nicht zu deinem Team.
          </EmptyState>
        </div>
      </TeamFrame>
    );
  const [members, absences, contacts, deals, tasks, history] =
    await Promise.all([
      listMembers(userId, team.id),
      listAbsences(userId, team.id),
      listContacts(userId, team.id, customer.id),
      customerDeals(userId, team.id, customer.id),
      listTasks(userId, team.id, { customerId: customer.id, done: false }),
      customerHistory(userId, customer.id),
    ]);
  return (
    <TeamFrame team={team} current="customers">
      <CustomerPage
        team={team}
        members={members}
        absences={absences}
        customer={customer}
        contacts={contacts}
        deals={deals}
        tasks={tasks}
        history={history}
      />
    </TeamFrame>
  );
}
