import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { TeamFrame } from "@/components/team/team-frame";
import { TeamPlanView } from "@/components/team/team-plan";
import {
  BILLING_CONFIG,
  isTeamPlan,
  TEAM_PLANS,
  usageComparedToPro,
  type TeamPlan,
} from "@/lib/billing/config";
import { effectivePlan } from "@/lib/billing/quota";
import { currentSubscription, customerIdFor } from "@/lib/billing/store";
import { billingConfigured } from "@/lib/billing/stripe";
import { requireProductSession } from "@/lib/product/session";
import { teamPlansOffered } from "@/lib/teams/order";
import { listMembers, teamOf } from "@/lib/teams/store";
import { ROUTINE_LIMITS } from "@/lib/agents/routines";
import { cloudAgentsAtOnce } from "@/lib/cloud-agents/limits";
import { liveLimits } from "@/lib/live/limits";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Plan des Teams" };

/** What one seat brings, from the configuration that grants it. */
function seatPoints(plan: TeamPlan) {
  return [
    `${usageComparedToPro(plan).toLocaleString("de-DE")}× das Kontingent von Pro, für jedes Mitglied`,
    `Bis zu ${ROUTINE_LIMITS[plan].routines} Routinen je Mitglied`,
    `Bis zu ${cloudAgentsAtOnce(plan)} Cloud Agents gleichzeitig, Live bis ${liveLimits(plan).minutes} Minuten`,
    "Top-Modelle und eigene API-Schlüssel",
  ];
}

export default async function TeamPlanPage({
  searchParams,
}: {
  searchParams: Promise<{ plaetze?: string; plan?: string | string[] }>;
}) {
  const { identity } = await requireProductSession();
  const { userId } = identity;
  const team = await teamOf(userId);
  if (!team) redirect("/app/team" as Route);
  const [members, offered, subscription, customer, { plaetze, plan }] =
    await Promise.all([
      listMembers(userId, team.id),
      teamPlansOffered(userId),
      currentSubscription(userId).catch(() => null),
      customerIdFor(userId).catch(() => null),
      searchParams,
    ]);
  // A plan of their own next to the seat; a team plan is the team's.
  const own = isTeamPlan(subscription?.plan)
    ? null
    : effectivePlan(subscription);
  return (
    <TeamFrame team={team} current="plan">
      <TeamPlanView
        team={team}
        leadName={
          members.find((member) => member.role === "owner")?.name ??
          "jemand anderes"
        }
        offered={offered}
        canPay={billingConfigured()}
        canOpenPortal={Boolean(customer)}
        ownPlan={own && own !== "free" ? BILLING_CONFIG.plans[own].label : null}
        changed={plaetze === "geaendert"}
        chosen={isTeamPlan(plan) ? plan : null}
        points={
          Object.fromEntries(
            TEAM_PLANS.map((plan) => [plan, seatPoints(plan)]),
          ) as Record<TeamPlan, string[]>
        }
      />
    </TeamFrame>
  );
}
