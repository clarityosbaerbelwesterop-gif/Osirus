import "server-only";
import { queryAs } from "../db/client";
import { csvLine } from "./csv";
import { COLUMN_LABEL } from "./customer-columns";
import { readHistory } from "./customer-history";
import {
  CUSTOMER_STATE_LABEL,
  historyText,
  PHASE_LABEL,
  type CustomerKind,
  type CustomerState,
  type DealPhase,
  type HistoryEntry,
} from "./customer-types";
import { listMembers } from "./store";
import { nameOf } from "./task-types";

// What a team has about its customers, as files for a spreadsheet. A page is
// read, written and sent before the next one is read, so a large team needs
// no more memory than a small one. Read as the person who asks: the policies
// of migration 052 let nobody see another team's.

export const EXPORTS = {
  customers: "kunden",
  deals: "vorgaenge",
  history: "verlauf",
} as const;
export type ExportList = keyof typeof EXPORTS;

/** The file in pieces: the names of the columns first, then line by line. */
export async function* exportCsv(
  userId: string,
  teamId: string,
  list: ExportList,
): AsyncGenerator<string> {
  const members = await listMembers(userId, teamId);
  const owner = (id: string | null) =>
    members.find((one) => one.userId === id)?.name ?? "";
  // The mark at the start tells a spreadsheet that it is UTF-8. It goes out
  // with the first lines: if those cannot be read, there is no file at all.
  let head = `\uFEFF${csvLine(COLUMNS[list])}`;
  for await (const lines of WRITERS[list](userId, teamId, owner)) {
    const piece = head + lines.map(csvLine).join("");
    head = "";
    if (piece) yield piece;
  }
  // Nobody there: the names of the columns alone.
  if (head) yield head;
}

type Owner = (id: string | null) => string;
type Lines = AsyncGenerator<string[][]>;

const COLUMNS: Record<ExportList, string[]> = {
  // Named as the import knows them: a file that was downloaded can be
  // changed and taken in again.
  customers: [
    COLUMN_LABEL.company,
    COLUMN_LABEL.website,
    COLUMN_LABEL.email,
    COLUMN_LABEL.phone,
    COLUMN_LABEL.city,
    COLUMN_LABEL.state,
    COLUMN_LABEL.note,
    COLUMN_LABEL.contact,
    COLUMN_LABEL.jobTitle,
    COLUMN_LABEL.contactEmail,
    COLUMN_LABEL.contactPhone,
    COLUMN_LABEL.contactNote,
    "Zuständig",
    "Angelegt am",
  ],
  deals: [
    "Vorgang",
    "Kunde",
    "Kontakt",
    "Phase",
    "Seit",
    "Betrag in Euro",
    "Abschluss erwartet",
    "Grund",
    "Zuständig",
    "Angelegt am",
  ],
  history: ["Kunde", "Datum", "Wer", "Was", "Text"],
};

const WRITERS: Record<
  ExportList,
  (userId: string, teamId: string, owner: Owner) => Lines
> = {
  async *customers(userId, teamId, owner) {
    for await (const page of customerPages(userId, teamId))
      yield page.flatMap((row) => customerLines(row, owner));
  },
  async *deals(userId, teamId, owner) {
    for await (const page of dealPages(userId, teamId))
      yield page.map((row) => dealLine(row, owner));
  },
  async *history(userId, teamId) {
    for await (const page of customerPages(userId, teamId))
      for (let at = 0; at < page.length; at += HISTORIES)
        yield (
          await Promise.all(
            page.slice(at, at + HISTORIES).map(async (customer) => {
              const entries = await wholeHistory(userId, customer.id);
              return entries.map((entry) => historyLine(customer, entry));
            }),
          )
        ).flat();
  },
};

const PAGE = 500;
/** So many histories are read side by side. */
const HISTORIES = 10;

/** One page after the other, each beginning behind the last row before. */
async function* pages<T>(read: (after: T | null) => Promise<T[]>) {
  let after: T | null = null;
  for (;;) {
    const rows: T[] = await read(after);
    yield rows;
    if (rows.length < PAGE) return;
    after = rows.at(-1)!;
  }
}

type ContactRow = {
  name: string;
  job_title: string | null;
  email: string | null;
  phone: string | null;
  note: string;
};
type CustomerRow = ContactRow & {
  id: string;
  name_key: string;
  kind: CustomerKind;
  website: string | null;
  city: string | null;
  state: CustomerState;
  owner_id: string | null;
  created_on: string;
  contacts: ContactRow[];
};

const customerPages = (userId: string, teamId: string) =>
  pages<CustomerRow>((after) =>
    queryAs(
      userId,
      `select k.id, k.name_key, k.kind, k.name, k.job_title, k.website,
              k.email, k.phone, k.city, k.note, k.state, k.owner_id,
              to_char(k.created_at at time zone 'Europe/Berlin',
                      'YYYY-MM-DD') as created_on,
              coalesce((
                select json_agg(json_build_object(
                         'name', c.name, 'job_title', c.job_title,
                         'email', c.email, 'phone', c.phone, 'note', c.note)
                         order by c.name_key, c.id)
                  from osirus.team_contacts c
                 where c.team_id = k.team_id and c.customer_id = k.id),
                '[]'::json) as contacts
         from osirus.team_customers k
        where k.team_id = $1::uuid
          and ($2::text is null or (k.name_key, k.id) > ($2, $3::uuid))
        order by k.name_key, k.id
        limit ${PAGE}`,
      [teamId, after?.name_key ?? null, after?.id ?? null],
    ),
  );

/** One line for each contact, or a single one without any. */
function customerLines(row: CustomerRow, owner: Owner) {
  const company = row.kind === "company";
  const contacts: (ContactRow | null)[] = company
    ? row.contacts.length
      ? row.contacts
      : [null]
    : // A private customer is their own contact.
      [{ ...row, note: "" }];
  return contacts.map((contact) => [
    company ? row.name : "",
    row.website ?? "",
    (company && row.email) || "",
    (company && row.phone) || "",
    row.city ?? "",
    CUSTOMER_STATE_LABEL[row.state],
    row.note,
    contact?.name ?? "",
    contact?.job_title ?? "",
    contact?.email ?? "",
    contact?.phone ?? "",
    contact?.note ?? "",
    owner(row.owner_id),
    dayCell(row.created_on),
  ]);
}

type DealRow = {
  id: string;
  created: string;
  title: string;
  customer: string;
  contact: string | null;
  phase: DealPhase;
  since: string;
  lost_reason: string | null;
  amount_cents: string | null;
  expected_on: string | null;
  owner_id: string | null;
  created_on: string;
};

const dealPages = (userId: string, teamId: string) =>
  pages<DealRow>((after) =>
    queryAs(
      userId,
      `select d.id, d.created_at::text as created, d.title,
              k.name as customer, c.name as contact, d.phase, d.lost_reason,
              to_char(d.phase_since at time zone 'Europe/Berlin',
                      'YYYY-MM-DD') as since,
              d.amount_cents::text as amount_cents,
              d.expected_on::text as expected_on, d.owner_id,
              to_char(d.created_at at time zone 'Europe/Berlin',
                      'YYYY-MM-DD') as created_on
         from osirus.team_deals d
         join osirus.team_customers k
           on k.team_id = d.team_id and k.id = d.customer_id
         left join osirus.team_contacts c
           on c.team_id = d.team_id and c.id = d.contact_id
        where d.team_id = $1::uuid
          and ($2::text is null
               or (d.created_at, d.id) > ($2::timestamptz, $3::uuid))
        order by d.created_at, d.id
        limit ${PAGE}`,
      [teamId, after?.created ?? null, after?.id ?? null],
    ),
  );

const dealLine = (row: DealRow, owner: Owner) => [
  row.title,
  row.customer,
  row.contact ?? "",
  PHASE_LABEL[row.phase],
  dayCell(row.since),
  row.amount_cents === null ? "" : amountCell(Number(row.amount_cents)),
  row.expected_on ? dayCell(row.expected_on) : "",
  row.lost_reason ?? "",
  owner(row.owner_id),
  dayCell(row.created_on),
];

/** Everything that happened with a customer, however much it is. */
async function wholeHistory(userId: string, customerId: string) {
  const entries: HistoryEntry[] = [];
  for (;;) {
    const last = entries.at(-1);
    const more = await readHistory(
      (text, params) => queryAs(userId, text, params),
      customerId,
      PAGE,
      last ? { day: last.happenedOn, position: last.position } : null,
    );
    entries.push(...more);
    if (more.length < PAGE) return entries.reverse();
  }
}

const historyLine = (
  customer: Pick<CustomerRow, "name" | "kind">,
  entry: HistoryEntry,
) => [
  customer.name,
  dayCell(entry.happenedOn),
  nameOf(entry.actor),
  historyText(entry, customer.kind),
  entry.body ?? "",
];

// As a German spreadsheet reads a day and a number it can add up.
const dayCell = (day: string) => day.split("-").reverse().join(".");
const amountCell = (cents: number) =>
  (cents / 100).toFixed(2).replace(".", ",");
