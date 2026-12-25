import "server-only";
import { querySystem } from "../db/client";
import { readHistory } from "./customer-history";
import type { DealFacts } from "./customer-material";
import {
  isWritten,
  type CustomerKind,
  type CustomerState,
  type DealPhase,
  type HistoryEntry,
} from "./customer-types";

// Whom a task is about, for the AI that stands in for an absent member: name,
// state, the deal and what people last wrote down. Not the contacts, not the
// other deals and tasks: the work does not need them.

const ENTRIES = 5;
/** Among the latest, since most of a history is written by itself. */
const LOOKED_THROUGH = 60;

export type CoverCustomer = {
  name: string;
  kind: CustomerKind;
  state: CustomerState;
  deal: DealFacts | null;
  /** What people last wrote down, latest first. */
  entries: HistoryEntry[];
};

export async function coverCustomer(
  taskId: string,
): Promise<CoverCustomer | null> {
  const [row] = await querySystem<{
    id: string;
    name: string;
    kind: CustomerKind;
    state: CustomerState;
    title: string | null;
    phase: DealPhase;
    phase_since: string | Date;
    lost_reason: string | null;
    amount_cents: string | null;
    expected_on: string | null;
  }>(
    `select k.id, k.name, k.kind, k.state, d.title, d.phase, d.phase_since,
            d.lost_reason, d.amount_cents::text as amount_cents,
            d.expected_on::text as expected_on
       from osirus.team_tasks t
       join osirus.team_customers k
         on k.team_id = t.team_id and k.id = t.customer_id
       left join osirus.team_deals d
         on d.team_id = t.team_id and d.id = t.deal_id
      where t.id = $1::uuid`,
    [taskId],
  );
  if (!row) return null;
  const history = await readHistory(querySystem, row.id, LOOKED_THROUGH);
  return {
    name: row.name,
    kind: row.kind,
    state: row.state,
    deal:
      row.title === null
        ? null
        : {
            title: row.title,
            phase: row.phase,
            phaseSince: new Date(row.phase_since).toISOString(),
            lostReason: row.lost_reason,
            amountCents:
              row.amount_cents === null ? null : Number(row.amount_cents),
            expectedOn: row.expected_on,
          },
    entries: history.filter((entry) => isWritten(entry.kind)).slice(0, ENTRIES),
  };
}
