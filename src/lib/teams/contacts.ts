import "server-only";
import { queryAs } from "../db/client";
import { assignments, unlessRefused } from "./customer-refusal";
import type { ContactView } from "./customer-types";

// The people at a company. A contact is a real person: deleting one takes
// along everything recorded about them (migration 052).

export async function listContacts(
  userId: string,
  teamId: string,
  customerId: string,
): Promise<ContactView[]> {
  const rows = await queryAs<{
    id: string;
    name: string;
    job_title: string | null;
    email: string | null;
    phone: string | null;
    note: string;
    entries: number;
    deletable: boolean;
  }>(
    userId,
    `select c.id, c.name, c.job_title, c.email, c.phone, c.note,
            (select count(*)::int from osirus.team_customer_events e
              where e.contact_id = c.id
                and e.kind in ('note', 'call', 'meeting', 'email')) as entries,
            osirus.may_delete_customer_data(c.team_id, c.created_by, null,
                                            c.id, null) as deletable
       from osirus.team_contacts c
      where c.team_id = $1::uuid and c.customer_id = $2::uuid
      order by c.name_key, c.id`,
    [teamId, customerId],
  );
  return rows.map(({ job_title, ...row }) => ({ ...row, jobTitle: job_title }));
}

export type ContactInput = {
  name: string;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
  note: string;
};

/** Add somebody to a company; null when there is no such company. */
export async function createContact(
  userId: string,
  teamId: string,
  customerId: string,
  input: ContactInput,
) {
  return unlessRefused(
    queryAs<{ id: string }>(
      userId,
      `insert into osirus.team_contacts
         (team_id, customer_id, name, job_title, email, phone, note, created_by)
       select k.team_id, k.id, $3, $4, $5, $6, $7, $8::uuid
         from osirus.team_customers k
        where k.id = $1::uuid and k.team_id = $2::uuid and k.kind = 'company'
       returning id`,
      [
        customerId,
        teamId,
        input.name,
        input.jobTitle,
        input.email,
        input.phone,
        input.note,
        userId,
      ],
    ).then((rows) => rows[0] ?? null),
  );
}

export async function changeContact(
  userId: string,
  teamId: string,
  contactId: string,
  change: Partial<ContactInput>,
) {
  const set = assignments(
    {
      name: "name = ?",
      jobTitle: "job_title = ?",
      email: "email = ?",
      phone: "phone = ?",
      note: "note = ?",
    },
    change,
    3,
  );
  return unlessRefused(
    queryAs<{ id: string }>(
      userId,
      `update osirus.team_contacts set ${set.sql}
        where id = $1::uuid and team_id = $2::uuid returning id`,
      [contactId, teamId, ...set.values],
    ).then((rows) => rows[0] ?? null),
  );
}
