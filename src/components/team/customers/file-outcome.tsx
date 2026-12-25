import type {
  FileContact,
  FileCustomer,
  LineNote,
} from "@/lib/teams/customer-file";
import { CUSTOMER_STATE_LABEL, KIND_LABEL } from "@/lib/teams/customer-types";
import { counted } from "./counted";

const SHOWN = 5;

/** What would come out of the file, as far as one can take it in. */
export function FileOutcome({ customers }: { customers: FileCustomer[] }) {
  const companies = customers.filter((one) => one.kind === "company");
  const people = customers.length - companies.length;
  const contacts = companies.reduce((sum, one) => sum + one.contacts.length, 0);
  const rest = customers.length - SHOWN;
  return (
    <>
      <p role="status">
        {[
          companies.length
            ? counted(companies.length, "Firma", "Firmen") +
              (contacts
                ? ` mit ${counted(contacts, "Kontakt", "Kontakten")}`
                : "")
            : "",
          people ? counted(people, "Privatkunde", "Privatkunden") : "",
        ]
          .filter(Boolean)
          .join(" und ")}
        . Kunden, die dein Team schon hat, bekommen nur, was ihnen fehlt.
      </p>
      <ul className="item-list file-customers">
        {customers.slice(0, SHOWN).map((customer, index) => (
          <li key={index}>
            <strong>{customer.name}</strong>
            <span className="subtle">
              {[
                KIND_LABEL[customer.kind],
                customer.state && CUSTOMER_STATE_LABEL[customer.state],
                customer.city,
                ...reached(customer),
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            {customer.contacts.slice(0, 3).map((contact, at) => (
              <span key={at} className="subtle">
                {[contact.name, ...reached(contact)].join(" · ")}
              </span>
            ))}
            {customer.contacts.length > 3 ? (
              <span className="subtle">
                und{" "}
                {counted(customer.contacts.length - 3, "weiterer", "weitere")}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {rest > 0 ? (
        <p className="subtle">und {counted(rest, "weiterer", "weitere")}</p>
      ) : null}
    </>
  );
}

const reached = ({ jobTitle, email, phone }: FileContact) =>
  [jobTitle, email, phone].filter((one) => one !== null);

const LISTED = 20;

/** Lines that stop the file, or that are worth a look. */
export function LineNotes({ notes }: { notes: LineNote[] }) {
  const rest = notes.length - LISTED;
  return (
    <ul className="file-notes">
      {notes.slice(0, LISTED).map((note, index) => (
        <li key={index}>
          Zeile {note.line.toLocaleString("de-DE")}: {note.text}
        </li>
      ))}
      {rest > 0 ? (
        <li>und {counted(rest, "weitere Stelle", "weitere Stellen")}</li>
      ) : null}
    </ul>
  );
}
