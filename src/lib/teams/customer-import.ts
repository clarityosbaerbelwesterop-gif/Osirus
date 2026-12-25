import "server-only";
import { queryAs } from "../db/client";
import type { FileContact, FileCustomer } from "./customer-file";
import { unlessRefused } from "./customer-refusal";
import type { CustomerState } from "./customer-types";

const contactRow = ({ name, jobTitle, email, phone, note }: FileContact) => ({
  name,
  job_title: jobTitle,
  email,
  phone,
  note,
});

/**
 * Take in what was read from a file: all of it or nothing, and each key once.
 * Says how many customers and contacts are new; now is false when the file
 * had been taken in before.
 */
export async function importCustomers(
  userId: string,
  input: {
    key: string;
    ownerId: string | null;
    /** For those the file says nothing about. */
    state: CustomerState | null;
    customers: readonly FileCustomer[];
  },
) {
  const rows = input.customers.map((customer) => ({
    ...contactRow(customer),
    kind: customer.kind,
    website: customer.website,
    city: customer.city,
    state: customer.state ?? input.state,
    contacts: customer.contacts.map(contactRow),
  }));
  return unlessRefused(
    queryAs<{
      outcome: "imported" | "already";
      customers: number;
      contacts: number;
    }>(
      userId,
      `select outcome, customers, contacts
         from osirus.import_customers($1::uuid, $2::uuid, $3::jsonb)`,
      [input.key, input.ownerId, JSON.stringify(rows)],
    ).then(([row]) => ({
      now: row!.outcome === "imported",
      customers: row!.customers,
      contacts: row!.contacts,
    })),
  );
}
