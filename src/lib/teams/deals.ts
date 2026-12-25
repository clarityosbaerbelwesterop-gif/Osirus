import "server-only";
import { queryAs } from "../db/client";
import { assignments, unlessRefused } from "./customer-refusal";
import {
  DEAL_PHASES,
  LISTED_DEALS,
  type DealPhase,
  type DealView,
  type PhaseTotals,
} from "./customer-types";

// Offers and orders, each at one customer. A trigger of migration 052 writes
// every change of phase and of responsibility into the customer's history.

type DealRow = {
  id: string;
  customer_id: string;
  customer_name: string;
  contact_id: string | null;
  title: string;
  amount_cents: string | null;
  phase: DealPhase;
  phase_since: string | Date;
  lost_reason: string | null;
  owner_id: string | null;
  expected_on: string | null;
  deletable: boolean;
};

const VIEW = `d.id, d.customer_id, k.name as customer_name, d.contact_id,
              d.title, d.amount_cents::text as amount_cents, d.phase,
              d.phase_since, d.lost_reason, d.owner_id,
              d.expected_on::text as expected_on,
              osirus.may_delete_customer_data(d.team_id, d.created_by, null,
                                              null, d.id) as deletable`;

/** Open deals by the day they are expected, settled ones latest first. */
const ORDER = `case when d.phase in ('won', 'lost') then d.phase_since end
                 desc nulls last,
               d.expected_on nulls last, d.created_at, d.id`;

const view = (row: DealRow): DealView => ({
  id: row.id,
  customerId: row.customer_id,
  customerName: row.customer_name,
  contactId: row.contact_id,
  title: row.title,
  amountCents: row.amount_cents === null ? null : Number(row.amount_cents),
  phase: row.phase,
  phaseSince: new Date(row.phase_since).toISOString(),
  lostReason: row.lost_reason,
  ownerId: row.owner_id,
  expectedOn: row.expected_on,
  deletable: row.deletable,
});

/** Everything under way with a customer, the open ones first. */
export async function customerDeals(
  userId: string,
  teamId: string,
  customerId: string,
): Promise<DealView[]> {
  const rows = await queryAs<DealRow>(
    userId,
    `select ${VIEW}
       from osirus.team_deals d
       join osirus.team_customers k on k.id = d.customer_id
      where d.team_id = $1::uuid and d.customer_id = $2::uuid
      order by d.phase in ('won', 'lost'), ${ORDER}
      limit 500`,
    [teamId, customerId],
  );
  return rows.map(view);
}

/** The first deals of every phase, for the overview. */
export async function listDeals(
  userId: string,
  teamId: string,
  filter: { mine: boolean; phase?: DealPhase; limit?: number },
): Promise<DealView[]> {
  const rows = await queryAs<DealRow>(
    userId,
    // Each phase stops at its limit on its own: a hundred new deals must not
    // push out the two that were won.
    `select shown.*
       from unnest($2::text[]) with ordinality as asked (phase, place)
       cross join lateral (
         select ${VIEW}, row_number() over (order by ${ORDER}) as rank
           from osirus.team_deals d
           join osirus.team_customers k on k.id = d.customer_id
          where d.team_id = $1::uuid and d.phase = asked.phase
            and ($3::uuid is null or d.owner_id = $3)
          order by rank
          limit $4::int
       ) shown
      order by asked.place, shown.rank`,
    [
      teamId,
      filter.phase ? [filter.phase] : DEAL_PHASES,
      filter.mine ? userId : null,
      filter.limit ?? LISTED_DEALS,
    ],
  );
  return rows.map(view);
}

/** How many deals a phase has, and what they add up to. */
export async function dealTotals(
  userId: string,
  teamId: string,
  mine: boolean,
): Promise<PhaseTotals> {
  const rows = await queryAs<{
    phase: DealPhase;
    count: number;
    cents: string;
  }>(
    userId,
    `select phase, count(*)::int as count,
            coalesce(sum(amount_cents), 0)::text as cents
       from osirus.team_deals
      where team_id = $1::uuid and ($2::uuid is null or owner_id = $2)
      group by phase`,
    [teamId, mine ? userId : null],
  );
  const totals = Object.fromEntries(
    DEAL_PHASES.map((phase) => [phase, { count: 0, cents: 0 }]),
  ) as PhaseTotals;
  for (const row of rows)
    totals[row.phase] = { count: row.count, cents: Number(row.cents) };
  return totals;
}

export type DealInput = {
  title: string;
  amountCents: number | null;
  phase: DealPhase;
  lostReason: string | null;
  ownerId: string | null;
  contactId: string | null;
  expectedOn: string | null;
};

export async function createDeal(
  userId: string,
  teamId: string,
  customerId: string,
  input: DealInput,
) {
  return unlessRefused(
    queryAs<{ id: string }>(
      userId,
      `insert into osirus.team_deals
         (team_id, customer_id, title, amount_cents, phase, lost_reason,
          owner_id, contact_id, expected_on, created_by)
       values ($1::uuid, $2::uuid, $3, $4::bigint, $5, $6, $7::uuid,
               $8::uuid, $9::date, $10::uuid)
       returning id`,
      [
        teamId,
        customerId,
        input.title,
        input.amountCents,
        input.phase,
        input.lostReason,
        input.ownerId,
        input.contactId,
        input.expectedOn,
        userId,
      ],
    ).then((rows) => rows[0]!),
  );
}

/** Change what is named. A deal that leaves "lost" has no reason any more. */
export async function changeDeal(
  userId: string,
  teamId: string,
  dealId: string,
  change: Partial<DealInput>,
) {
  const set = assignments(
    {
      title: "title = ?",
      amountCents: "amount_cents = ?::bigint",
      phase: "phase = ?",
      lostReason: "lost_reason = ?",
      ownerId: "owner_id = ?::uuid",
      contactId: "contact_id = ?::uuid",
      expectedOn: "expected_on = ?::date",
    },
    change.phase === undefined
      ? change
      : { ...change, lostReason: change.lostReason ?? null },
    3,
  );
  return unlessRefused(
    queryAs<{ id: string }>(
      userId,
      `update osirus.team_deals set ${set.sql}
        where id = $1::uuid and team_id = $2::uuid returning id`,
      [dealId, teamId, ...set.values],
    ).then((rows) => rows[0] ?? null),
  );
}
