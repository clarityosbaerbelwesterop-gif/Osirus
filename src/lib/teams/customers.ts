import "server-only";
import { queryAs } from "../db/client";
import { assignments, unlessRefused } from "./customer-refusal";
import {
  LISTED_CUSTOMERS,
  type CustomerCounts,
  type CustomerCursor,
  type CustomerKind,
  type CustomerRow,
  type CustomerState,
  type CustomerView,
  type SimilarCustomer,
} from "./customer-types";

// A team's customers. Every statement runs as the person who asks: the
// policies of migration 052 decide who reads, writes and deletes, and the
// triggers there write the history together with the change.

export type CustomerFilter = {
  search: string;
  state: CustomerState | null;
  mine: boolean;
  after: CustomerCursor | null;
};

/** One page of the list, in the order of the names. */
export async function listCustomers(
  userId: string,
  teamId: string,
  filter: CustomerFilter,
): Promise<{ customers: CustomerRow[]; next: CustomerCursor | null }> {
  const rows = await queryAs<{
    id: string;
    kind: CustomerKind;
    name: string;
    name_key: string;
    city: string | null;
    state: CustomerState;
    owner_id: string | null;
    contact: string | null;
    open_deals: number;
    open_cents: string;
  }>(
    userId,
    // The page first and what is shown next to each name afterwards, so that
    // the deals of fifty customers are added up and not those of thousands.
    `with asked as (
       select nullif(osirus.text_key($2), '') as words,
              nullif(lower(btrim($2)), '') as address
     ), page as (
       select k.id, k.kind, k.name, k.name_key, k.city, k.state, k.owner_id
         from osirus.team_customers k
        where k.team_id = $1::uuid
          and ($3::text is null or k.state = $3)
          and ($4::uuid is null or k.owner_id = $4)
          and ($5::text is null or (k.name_key, k.id) > ($5, $6::uuid))
          and ((select words from asked) is null
               or strpos(k.name_key, (select words from asked)) > 0
               or strpos(lower(k.email), (select address from asked)) > 0
               or k.id in (
                 select c.customer_id from osirus.team_contacts c, asked
                  where c.team_id = $1::uuid
                    and (strpos(c.name_key, asked.words) > 0
                         or strpos(lower(c.email), asked.address) > 0)))
        order by k.name_key, k.id
        limit ${LISTED_CUSTOMERS + 1}
     )
     select page.*, person.name as contact, deals.open_deals, deals.open_cents
       from page
       cross join asked
       left join lateral (
         select c.name from osirus.team_contacts c
          where c.team_id = $1::uuid and c.customer_id = page.id
          -- Whom the search found, else whoever was there first.
          order by (strpos(c.name_key, asked.words) > 0
                    or strpos(lower(c.email), asked.address) > 0) is true desc,
                   c.created_at, c.id
          limit 1
       ) person on true
       cross join lateral (
         select count(*)::int as open_deals,
                coalesce(sum(d.amount_cents), 0)::text as open_cents
           from osirus.team_deals d
          where d.team_id = $1::uuid and d.customer_id = page.id
            and d.phase not in ('won', 'lost')
       ) deals
      order by page.name_key, page.id`,
    [
      teamId,
      filter.search,
      filter.state,
      filter.mine ? userId : null,
      filter.after?.key ?? null,
      filter.after?.id ?? null,
    ],
  );
  const shown = rows.slice(0, LISTED_CUSTOMERS);
  const last = shown.at(-1);
  return {
    customers: shown.map((row) => ({
      id: row.id,
      kind: row.kind,
      name: row.name,
      city: row.city,
      state: row.state,
      ownerId: row.owner_id,
      contact: row.contact,
      openDeals: row.open_deals,
      openCents: Number(row.open_cents),
    })),
    next:
      rows.length > shown.length && last
        ? { key: last.name_key, id: last.id }
        : null,
  };
}

/** How many customers there are in each state: the team's, or one's own. */
export async function countCustomers(
  userId: string,
  teamId: string,
  mine: boolean,
): Promise<CustomerCounts> {
  const [row] = await queryAs<CustomerCounts>(
    userId,
    `select count(*) filter (where state = 'lead')::int as lead,
            count(*) filter (where state = 'customer')::int as customer,
            count(*) filter (where state = 'former')::int as former
       from osirus.team_customers
      where team_id = $1::uuid and ($2::uuid is null or owner_id = $2)`,
    [teamId, mine ? userId : null],
  );
  return row ?? { lead: 0, customer: 0, former: 0 };
}

export async function loadCustomer(
  userId: string,
  teamId: string,
  customerId: string,
): Promise<CustomerView | null> {
  const [row] = await queryAs<{
    id: string;
    kind: CustomerKind;
    name: string;
    job_title: string | null;
    website: string | null;
    email: string | null;
    phone: string | null;
    city: string | null;
    note: string;
    state: CustomerState;
    owner_id: string | null;
    created_at: string | Date;
    entries: number;
    tasks: number;
    deletable: boolean;
  }>(
    userId,
    `select k.id, k.kind, k.name, k.job_title, k.website, k.email, k.phone,
            k.city, k.note, k.state, k.owner_id, k.created_at,
            (select count(*)::int from osirus.team_customer_events e
              where e.customer_id = k.id
                and e.kind in ('note', 'call', 'meeting', 'email')) as entries,
            (select count(*)::int from osirus.team_tasks t
              where t.customer_id = k.id) as tasks,
            osirus.may_delete_customer_data(k.team_id, k.created_by, k.id,
                                            null, null) as deletable
       from osirus.team_customers k
      where k.id = $1::uuid and k.team_id = $2::uuid`,
    [customerId, teamId],
  );
  return row
    ? {
        id: row.id,
        kind: row.kind,
        name: row.name,
        jobTitle: row.job_title,
        website: row.website,
        email: row.email,
        phone: row.phone,
        city: row.city,
        note: row.note,
        state: row.state,
        ownerId: row.owner_id,
        createdAt: new Date(row.created_at).toISOString(),
        entries: row.entries,
        tasks: row.tasks,
        deletable: row.deletable,
      }
    : null;
}

export type CustomerInput = {
  kind: CustomerKind;
  name: string;
  jobTitle?: string | null;
  website?: string | null;
  email: string | null;
  phone: string | null;
  city: string | null;
  note: string;
  state: CustomerState;
  ownerId: string | null;
};

export async function createCustomer(
  userId: string,
  teamId: string,
  input: CustomerInput,
) {
  return unlessRefused(
    queryAs<{ id: string }>(
      userId,
      `insert into osirus.team_customers
         (team_id, kind, name, job_title, website, email, phone, city, note,
          state, owner_id, created_by)
       values ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::uuid,
               $12::uuid)
       returning id`,
      [
        teamId,
        input.kind,
        input.name,
        input.jobTitle ?? null,
        input.website ?? null,
        input.email,
        input.phone,
        input.city,
        input.note,
        input.state,
        input.ownerId,
        userId,
      ],
    ).then((rows) => rows[0]!),
  );
}

export type CustomerChange = Partial<Omit<CustomerInput, "kind">>;

/** Change what is named; null when there is no such customer. */
export async function changeCustomer(
  userId: string,
  teamId: string,
  customerId: string,
  change: CustomerChange,
) {
  const set = assignments(
    {
      name: "name = ?",
      jobTitle: "job_title = ?",
      website: "website = ?",
      email: "email = ?",
      phone: "phone = ?",
      city: "city = ?",
      note: "note = ?",
      state: "state = ?",
      ownerId: "owner_id = ?::uuid",
    },
    change,
    3,
  );
  return unlessRefused(
    queryAs<{ id: string }>(
      userId,
      `update osirus.team_customers set ${set.sql}
        where id = $1::uuid and team_id = $2::uuid returning id`,
      [customerId, teamId, ...set.values],
    ).then((rows) => rows[0] ?? null),
  );
}

/** Who might be the same as somebody about to be created. Only a hint. */
export async function similarCustomers(
  userId: string,
  teamId: string,
  typed: { name: string; website: string | null; email: string | null },
): Promise<SimilarCustomer[]> {
  return queryAs<SimilarCustomer>(
    userId,
    `with typed as (
       select nullif(osirus.customer_key($2), '') as match_key,
              nullif(osirus.text_key($2), '') as name_key,
              osirus.web_domain($3) as domain, $4::text as email
     ), people as (
       select c.customer_id, bool_or(lower(c.email) = typed.email) as reached
         from osirus.team_contacts c, typed
        where c.team_id = $1::uuid
          and (lower(c.email) = typed.email or c.name_key = typed.name_key)
        group by c.customer_id
     )
     select k.id, k.kind, k.name, k.city,
            case
              when k.match_key = typed.match_key then 'name'
              when k.domain = typed.domain then 'website'
              when lower(k.email) = typed.email or people.reached then 'email'
              else 'contact'
            end as why
       from osirus.team_customers k
       cross join typed
       left join people on people.customer_id = k.id
      where k.team_id = $1::uuid
        and (k.match_key = typed.match_key or k.domain = typed.domain
             or lower(k.email) = typed.email
             or people.customer_id is not null)
      order by (k.match_key = typed.match_key) is true desc,
               (k.domain = typed.domain) is true desc,
               (lower(k.email) = typed.email or people.reached) is true desc,
               k.name_key, k.id
      limit 5`,
    [teamId, typed.name, typed.website, typed.email],
  );
}
