import "server-only";
import { queryAs } from "../db/client";
import { unlessRefused } from "./customer-refusal";
import {
  LISTED_ENTRIES,
  type CustomerField,
  type EntryKind,
  type HistoryEntry,
  type HistoryKind,
  type HistoryPage,
} from "./customer-types";

// What has happened with a customer. People add notes, calls, meetings and
// e-mails; everything else the database writes down itself (migration 052).

type Query = <T>(text: string, params: unknown[]) => Promise<T[]>;

/** The entries before one of them, or the latest; newest first. */
export async function customerHistory(
  userId: string,
  customerId: string,
  before: { day: string; position: string } | null = null,
): Promise<HistoryPage> {
  const entries = await readHistory(
    (text, params) => queryAs(userId, text, params),
    customerId,
    LISTED_ENTRIES + 1,
    before,
  );
  return {
    entries: entries.slice(0, LISTED_ENTRIES),
    more: entries.length > LISTED_ENTRIES,
  };
}

export async function readHistory(
  query: Query,
  customerId: string,
  limit: number,
  before: { day: string; position: string } | null = null,
): Promise<HistoryEntry[]> {
  const rows = await query<{
    id: string;
    position: string;
    kind: HistoryKind;
    actor_id: string | null;
    actor_name: string | null;
    happened_on: string;
    contact_id: string | null;
    contact_name: string | null;
    deal_id: string | null;
    deal_title: string | null;
    from_id: string | null;
    from_name: string | null;
    to_id: string | null;
    to_name: string | null;
    from_value: string | null;
    to_value: string | null;
    fields: CustomerField[] | null;
    body: string | null;
    from_ai: boolean;
    created_at: string | Date;
  }>(
    `select h.id, h.entry_position::text as position, h.kind, h.actor_id,
            h.actor_name, h.happened_on::text as happened_on, h.contact_id,
            h.contact_name, h.deal_id, h.deal_title, h.from_id, h.from_name,
            h.to_id, h.to_name, h.from_value, h.to_value, h.fields, h.body,
            h.from_ai, h.created_at
       from osirus.team_customer_history($1::uuid, $2::date, $3::bigint,
                                         $4::int) h`,
    [customerId, before?.day ?? null, before?.position ?? null, limit],
  );
  return rows.map((row) => ({
    id: row.id,
    position: row.position,
    kind: row.kind,
    actor: { id: row.actor_id, name: row.actor_name },
    happenedOn: row.happened_on,
    contact: { id: row.contact_id, name: row.contact_name },
    deal: { id: row.deal_id, title: row.deal_title },
    from: { id: row.from_id, name: row.from_name },
    to: { id: row.to_id, name: row.to_name },
    fromValue: row.from_value,
    toValue: row.to_value,
    fields: row.fields ?? [],
    body: row.body,
    fromAi: row.from_ai,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

export type EntryInput = {
  kind: EntryKind;
  body: string;
  happenedOn: string;
  contactId: string | null;
  fromAi: boolean;
};

export async function writeEntry(
  userId: string,
  teamId: string,
  customerId: string,
  input: EntryInput,
) {
  return unlessRefused(
    queryAs<{ id: string }>(
      userId,
      `insert into osirus.team_customer_events
         (team_id, customer_id, kind, actor_id, happened_on, contact_id, body,
          from_ai)
       values ($1::uuid, $2::uuid, $3, $4::uuid, $5::date, $6::uuid, $7,
               $8::boolean)
       returning id`,
      [
        teamId,
        customerId,
        input.kind,
        userId,
        input.happenedOn,
        input.contactId,
        input.body,
        input.fromAi,
      ],
    ).then((rows) => rows[0]!),
  );
}
