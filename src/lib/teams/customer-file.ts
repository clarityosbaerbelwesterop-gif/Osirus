import { parseCsv } from "./csv";
import {
  COLUMN_LABEL,
  COLUMN_LIMIT,
  FILE_FIELDS,
  isNote,
  speaksForItself,
  stateOf,
  valueOf,
  type FileField,
} from "./customer-columns";
import {
  CUSTOMER_LIMITS,
  type CustomerKind,
  type CustomerState,
} from "./customer-types";
import { mailAddress, webAddress, webLabel } from "./customer-values";
import { plainText, singleLine } from "./plain-text";

// From the lines of a file to customers with their contacts. The browser
// shows what comes out of it, the server reads the same text the same way
// and stores it. Nothing is dropped silently: what cannot be read stops the
// file, and what has no place of its own goes into the note.

export const MOST_LINES = 2_000;
/** The whole request; the servers take no more than 4.5 MB. */
export const MOST_BYTES = 4_000_000;

const number = (count: number) => count.toLocaleString("de-DE");

export type CustomerFile = {
  header: string[];
  rows: {
    /** As the spreadsheet counts them. */ line: number;
    cells: string[];
  }[];
};

/** A chosen file, or what is wrong with it as a whole. */
export function openCustomerFile(
  text: string,
): CustomerFile | { problem: string } {
  const { rows, openQuote } = parseCsv(text);
  if (openQuote)
    return {
      problem: `In Zeile ${number(openQuote)} beginnt ein Anführungszeichen, das nirgends endet. Ergänze oder entferne es in der Datei.`,
    };
  const [header, ...below] = rows
    .map((cells, index) => ({ line: index + 1, cells }))
    .filter(({ cells }) => cells.some((cell) => cell.trim()));
  if (!header) return { problem: "In dieser Datei steht nichts." };
  if (!below.length)
    return { problem: "Unter den Spaltennamen steht in dieser Datei nichts." };
  if (below.length > MOST_LINES)
    return {
      problem: `Die Datei hat ${number(below.length)} Zeilen. Auf einmal gehen höchstens ${number(MOST_LINES)}. Teile sie auf.`,
    };
  return { header: header.cells.map(singleLine), rows: below };
}

/** What is missing before the columns make customers; null when nothing is. */
export function columnsProblem(columns: readonly (FileField | null)[]) {
  const twice = FILE_FIELDS.find(
    (field) =>
      !isNote(field) && columns.filter((one) => one === field).length > 1,
  );
  if (twice)
    return `„${COLUMN_LABEL[twice]}“ ist für mehrere Spalten gewählt. Behalte eine davon.`;
  return (["company", "contact", "firstName", "lastName"] as const).some(
    (field) => columns.includes(field),
  )
    ? null
    : "Sag noch, in welcher Spalte die Namen stehen: „Firma“, „Kontakt“ oder „Nachname“.";
}

export type FileContact = {
  name: string;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
  note: string;
};
export type FileCustomer = FileContact & {
  kind: CustomerKind;
  website: string | null;
  city: string | null;
  /** Null when the file does not say. */
  state: CustomerState | null;
  contacts: FileContact[];
};
export type LineNote = { line: number; text: string };

/** The customers of a file, what stops it, and what is worth knowing. */
export function readCustomers(
  file: CustomerFile,
  columns: readonly (FileField | null)[],
): { customers: FileCustomer[]; errors: LineNote[]; hints: LineNote[] } {
  const errors: LineNote[] = [];
  const hints: LineNote[] = [];
  const known = new Map<string, { line: number; customer: FileCustomer }[]>();
  const customers: FileCustomer[] = [];
  for (const { line, cells } of file.rows) {
    const read = readLine(cells, columns, file.header, (text) =>
      errors.push({ line, text }),
    );
    if (!read) continue;
    const key = nameKey(read.name);
    const alike = known.get(key) ?? [];
    const same = alike.find((one) => sameCustomer(one.customer, read));
    if (same) {
      merge(same.customer, read, (what) =>
        hints.push({
          line,
          text: `Zu „${what.name}“ (auch in Zeile ${number(same.line)}) gibt es zwei Angaben bei „${what.field}“. Es bleibt bei der ersten.`,
        }),
      );
      continue;
    }
    customers.push(read);
    known.set(key, [...alike, { line, customer: read }]);
  }
  return { customers, errors, hints };
}

type Values = Record<FileField, string>;

/** What a line says about each field; several columns make one note. */
function valuesOf(
  cells: readonly string[],
  columns: readonly (FileField | null)[],
  header: readonly string[],
) {
  const values = Object.fromEntries(
    FILE_FIELDS.map((field) => [field, ""]),
  ) as Values;
  columns.forEach((field, column) => {
    const text = valueOf(cells[column]);
    if (!field || !text) return;
    if (!isNote(field)) values[field] = singleLine(text);
    else
      values[field] = lines(
        values[field],
        speaksForItself(header[column]!)
          ? plainText(text)
          : `${header[column]}: ${plainText(text)}`,
      );
  });
  return values;
}

const lines = (...parts: string[]) => parts.filter(Boolean).join("\n");
const inShort = (text: string) =>
  text.length > 60 ? `${text.slice(0, 60)}…` : text;

/** One line as a customer with at most one contact, or null. */
function readLine(
  cells: readonly string[],
  columns: readonly (FileField | null)[],
  header: readonly string[],
  fail: (text: string) => void,
): FileCustomer | null {
  if (cells.slice(header.length).some((cell) => cell.trim())) {
    fail(
      "Hier stehen mehr Felder als in der Kopfzeile. Oft fehlen Anführungszeichen um einen Text, in dem das Trennzeichen vorkommt.",
    );
    return null;
  }
  const values = valuesOf(cells, columns, header);
  if (!Object.values(values).some(Boolean)) return null;
  const person =
    values.contact || singleLine(`${values.firstName} ${values.lastName}`);
  if (!values.company && !person) {
    fail("Hier fehlt der Name: Es steht weder eine Firma noch ein Kontakt da.");
    return null;
  }

  for (const [field, limit] of Object.entries(COLUMN_LIMIT))
    if (values[field as FileField].length > limit)
      fail(
        `„${COLUMN_LABEL[field as FileField]}“ ist hier länger als ${number(limit)} Zeichen.`,
      );
  if (person.length > CUSTOMER_LIMITS.name)
    fail(
      `Der Name des Kontakts ist hier länger als ${number(CUSTOMER_LIMITS.name)} Zeichen.`,
    );
  const read = <T>(
    field: FileField,
    reads: (text: string) => T | null,
    wrong: (text: string) => string,
  ) => {
    if (!values[field]) return null;
    const value = reads(values[field]);
    if (value === null)
      fail(`„${inShort(values[field])}“ ${wrong(values[field])}`);
    return value;
  };
  const noMail = (text: string) =>
    /@.*@/.test(text)
      ? "sind mehrere E-Mail-Adressen. Hier passt nur eine."
      : "ist keine E-Mail-Adresse.";
  const website = read("website", webAddress, () => "ist keine Website.");
  const email = read("email", mailAddress, noMail);
  const contactEmail = read("contactEmail", mailAddress, noMail);
  const state = read(
    "state",
    stateOf,
    () => "ist kein Stand. Es gibt Interessent, Kunde und Ehemalig.",
  );
  const phone = values.phone || null;
  const contactPhone = values.contactPhone || null;

  // What has no place of its own goes into the note, with its name before it.
  const beside = (field: FileField, value: string | null) =>
    value ? `${COLUMN_LABEL[field]}: ${value}` : "";
  const shared = { city: values.city || null, state };
  const customer: FileCustomer = values.company
    ? {
        ...shared,
        kind: "company",
        name: values.company,
        jobTitle: null,
        website,
        // Without a name it is not somebody's address but the company's.
        email: person ? email : (email ?? contactEmail),
        phone: person ? phone : (phone ?? contactPhone),
        note: person
          ? values.note
          : lines(
              values.note,
              values.contactNote,
              beside("jobTitle", values.jobTitle),
              beside("contactEmail", email && contactEmail),
              beside("contactPhone", phone && contactPhone),
            ),
        contacts: person
          ? [
              {
                name: person,
                jobTitle: values.jobTitle || null,
                email: contactEmail,
                phone: contactPhone,
                note: values.contactNote,
              },
            ]
          : [],
      }
    : {
        // Nobody's employee: a private customer.
        ...shared,
        kind: "person",
        name: person,
        jobTitle: values.jobTitle || null,
        website: null,
        email: contactEmail ?? email,
        phone: contactPhone ?? phone,
        note: lines(
          values.note,
          values.contactNote,
          beside("website", website),
          beside("email", contactEmail && email),
          beside("phone", contactPhone && phone),
        ),
        contacts: [],
      };
  for (const { note } of [customer, ...customer.contacts])
    if (note.length > CUSTOMER_LIMITS.note)
      fail(
        `Die Notiz ist hier länger als ${number(CUSTOMER_LIMITS.note)} Zeichen.`,
      );
  return customer;
}

/** A name as the search compares it (osirus.text_key): Müller is mueller. */
const nameKey = (name: string) =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[äöüß]/g, (letter) => UMLAUT[letter]!)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
const UMLAUT: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };

const domainOf = (address: string) => webLabel(address).split(/[/:?#]/)[0]!;
/** Nothing speaks against it when one of them is silent. */
const agree = (
  a: string | null,
  b: string | null,
  key: (text: string) => string = nameKey,
) => !a || !b || key(a) === key(b);

/** Of the same name: also the same customer? As import_customers sees it. */
const sameCustomer = (a: FileCustomer, b: FileCustomer) =>
  a.kind === b.kind &&
  agree(a.city, b.city) &&
  agree(a.website, b.website, domainOf) &&
  (a.kind === "company" || agree(a.email, b.email));

type Conflict = (what: { name: string; field: string }) => void;

/** One more line about a customer: what is new is added, the rest stays. */
function merge(known: FileCustomer, next: FileCustomer, conflict: Conflict) {
  const company = known.kind === "company";
  complete(known, next, conflict, {
    jobTitle: COLUMN_LABEL.jobTitle,
    email: COLUMN_LABEL[company ? "email" : "contactEmail"],
    phone: COLUMN_LABEL[company ? "phone" : "contactPhone"],
  });
  known.website ??= next.website;
  known.city ??= next.city;
  if (known.state && next.state && known.state !== next.state)
    conflict({ name: known.name, field: COLUMN_LABEL.state });
  known.state ??= next.state;
  for (const contact of next.contacts) {
    const same = known.contacts.find(
      (one) =>
        nameKey(one.name) === nameKey(contact.name) &&
        agree(one.email, contact.email),
    );
    if (same)
      complete(same, contact, conflict, {
        jobTitle: COLUMN_LABEL.jobTitle,
        email: COLUMN_LABEL.contactEmail,
        phone: COLUMN_LABEL.contactPhone,
      });
    else known.contacts.push(contact);
  }
}

/** How two entries of a field are compared; a number however it is spaced. */
const ALIKE = {
  jobTitle: nameKey,
  email: (text: string) => text.toLowerCase(),
  phone: (text: string) => text.replace(/[^\d+]/g, ""),
} as const;

function complete(
  known: FileContact,
  next: FileContact,
  conflict: Conflict,
  labels: Record<"jobTitle" | "email" | "phone", string>,
) {
  for (const field of ["jobTitle", "email", "phone"] as const) {
    if (!agree(known[field], next[field], ALIKE[field]))
      conflict({ name: known.name, field: labels[field] });
    known[field] ??= next[field];
  }
  // Two notes are two notes, unless the file repeats the same one.
  if (!next.note || known.note.split("\n\n").includes(next.note)) return;
  const both = [known.note, next.note].filter(Boolean).join("\n\n");
  if (both.length <= CUSTOMER_LIMITS.note) known.note = both;
  else conflict({ name: known.name, field: COLUMN_LABEL.note });
}
