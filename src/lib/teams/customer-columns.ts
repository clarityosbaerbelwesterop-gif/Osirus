import { cellValue } from "./csv";
import { CUSTOMER_LIMITS, type CustomerState } from "./customer-types";
import { mailAddress, webAddress } from "./customer-values";

// Which column of a file is what. The names other programs give their columns
// are only a first guess: the person sees it and can change it.

export const FILE_FIELDS = [
  "company",
  "website",
  "email",
  "phone",
  "city",
  "state",
  "note",
  "contact",
  "firstName",
  "lastName",
  "jobTitle",
  "contactEmail",
  "contactPhone",
  "contactNote",
] as const;
export type FileField = (typeof FILE_FIELDS)[number];

/** Also the names of the columns in a file the team downloads. */
export const COLUMN_LABEL: Record<FileField, string> = {
  company: "Firma",
  website: "Website",
  email: "E-Mail der Firma",
  phone: "Telefon der Firma",
  city: "Ort",
  state: "Stand",
  note: "Notiz",
  contact: "Kontakt",
  firstName: "Vorname",
  lastName: "Nachname",
  jobTitle: "Funktion",
  contactEmail: "E-Mail des Kontakts",
  contactPhone: "Telefon des Kontakts",
  contactNote: "Notiz zum Kontakt",
};

/** Fields that take several columns: each becomes a line of the note. */
export const isNote = (field: FileField | null) =>
  field === "note" || field === "contactNote";

/** The longest text of a field that takes any text. */
export const COLUMN_LIMIT: Partial<Record<FileField, number>> = {
  company: CUSTOMER_LIMITS.name,
  city: CUSTOMER_LIMITS.city,
  jobTitle: CUSTOMER_LIMITS.jobTitle,
  phone: CUSTOMER_LIMITS.phone,
  contactPhone: CUSTOMER_LIMITS.phone,
};

/** What a cell says; "-", "n/a" and "k. A." say that there is nothing. */
export function valueOf(cell: string | undefined) {
  const text = cellValue(cell ?? "").trim();
  return /^([-–—./?]+|n\/a|k\. ?a\.)$/i.test(text) ? "" : text;
}

/** Small letters, and a single space for whatever is between the words. */
const wordsOf = (text: string) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const STATE_WORDS: [CustomerState, RegExp][] = [
  [
    "lead",
    /^(interessent(in|en)?|leads?|prospects?|potenzieller kunde|neukontakt)$/,
  ],
  [
    "customer",
    /^((aktiver |bestands|stamm)?kunde|kund(in|en)|customers?|clients?|aktiv|active)$/,
  ],
  [
    "former",
    /^(ehemalig(er?|er kunde)?|ex ?kunde|former( customer)?|inaktiv|inactive|churned)$/,
  ],
];

/** "Bestandskunde", "Lead": the state that is meant, or null. */
export function stateOf(text: string): CustomerState | null {
  const words = wordsOf(text);
  return STATE_WORDS.find(([, named]) => named.test(words))?.[0] ?? null;
}

/** mail, phone and name alone do not say whose they are. */
type Guess = FileField | "anyMail" | "anyPhone" | "mobile" | "anyName";

const OF_COMPANY =
  /firm|unternehm|organi[sz]ation|compan|account|betrieb|zentrale/;
const OF_CONTACT = /kontakt|ansprech|contact|person/;
const NOTE = /notiz|bemerkung|anmerkung|kommentar|comment|remark|^notes?$/;

/** From the more telling words to the less; the first that fits counts. */
const NAMED: [RegExp, Guess, { company?: Guess; contact?: Guess }?][] = [
  [/vorname|(first|given) ?name/, "firstName"],
  [/nachname|familienname|zuname|(last|family) ?name|surname/, "lastName"],
  [
    /^mail( |$)|e ?mail|mailadresse/,
    "anyMail",
    { company: "email", contact: "contactEmail" },
  ],
  [/mobil|handy|cell ?phone/, "mobile"],
  [
    /telefon|phone|rufnummer|festnetz|^tel( |$)/,
    "anyPhone",
    { company: "phone", contact: "contactPhone" },
  ],
  [
    /web ?(site|seite|adresse)|internet|homepage|domain|^(web|url|www)$/,
    "website",
  ],
  [/(^| )(ort|stadt|wohnort|firmensitz|city|town)( |$)/, "city"],
  [NOTE, "note", { contact: "contactNote" }],
  // No field of their own, and too good to be left behind.
  [
    /stra(ß|ss)e|street|anschrift|adress|postleitzahl|^plz|^zip|postal|postcode|^land$|country|bundesland|kunden ?(nr|nummer)|customer (id|no|number)|^ust ?id|^fax/,
    "note",
  ],
  [/^((kunden)?status|stand|lifecycle ?stage)$/, "state"],
  [
    /funktion|position|^rolle$|(berufs|stellen)bezeichnung|jobtitel|(^| )title$/,
    "jobTitle",
  ],
  [/^(abteilung|department)$/, "contactNote"],
  [/^(kunden?( ?name)?|customer( ?name)?|client)$/, "company"],
  [
    /(^|[^a-z])name( |$)|name$|^(voller|vollständiger) name$/,
    "anyName",
    { company: "company", contact: "contact" },
  ],
  [/^(kontakt(person)?|ansprechpartner(in)?|contact|person)$/, "contact"],
  [
    /(^| )(firma|unternehmen|organi[sz]ation|company|account|betrieb)$/,
    "company",
  ],
];

const EXACT = new Map<string, Guess>(
  FILE_FIELDS.map((field) => [wordsOf(COLUMN_LABEL[field]), field]),
);

function guessOf(name: string): Guess | null {
  const words = wordsOf(name);
  const exact = EXACT.get(words);
  if (exact) return exact;
  const [, guess, whose] = NAMED.find(([named]) => named.test(words)) ?? [];
  if (!guess) return null;
  if (OF_CONTACT.test(words)) return whose?.contact ?? guess;
  if (OF_COMPANY.test(words)) return whose?.company ?? guess;
  return guess;
}

const most = (reads: (text: string) => unknown) => (values: string[]) =>
  values.filter(reads).length * 2 >= values.length;

/** Whether what stands in a column is what its name promises. */
const FITS: Partial<Record<FileField, (values: string[]) => boolean>> = {
  email: most(mailAddress),
  contactEmail: most(mailAddress),
  website: most(webAddress),
  phone: most((text) => /\d{3}/.test(text)),
  contactPhone: most((text) => /\d{3}/.test(text)),
  // A single word nobody knows would stop the whole file.
  state: (values) => values.every(stateOf),
};

/** The first guess for every column; null for those that stay behind. */
export function matchColumns(
  header: readonly string[],
  rows: readonly (readonly string[])[],
): (FileField | null)[] {
  const contents = header.map((_, column) =>
    rows.map((row) => valueOf(row[column])).filter(Boolean),
  );
  // An empty column has nothing to say, whatever its name.
  const guesses = header.map((name, column) =>
    contents[column]!.length ? guessOf(name) : null,
  );
  const has = (guess: Guess) => guesses.includes(guess);
  // "Name" next to a first name is the last one, next to a company somebody
  // there, and alone the company itself.
  const name: FileField = has("firstName")
    ? "lastName"
    : has("company")
      ? "contact"
      : "company";
  const people =
    has("firstName") ||
    has("lastName") ||
    has("contact") ||
    (has("anyName") && name === "contact");
  const phone: FileField = people ? "contactPhone" : "phone";
  const note: FileField = people ? "contactNote" : "note";
  const meant = (guess: Guess): FileField => {
    switch (guess) {
      case "anyName":
        return name;
      case "anyMail":
        return people ? "contactEmail" : "email";
      case "anyPhone":
        return phone;
      case "mobile":
        // The only number there is, or one more.
        return has("anyPhone") || has(phone) ? note : phone;
      default:
        return guess;
    }
  };
  const taken = new Set<FileField>();
  return guesses.map((guess, column) => {
    if (!guess) return null;
    let field: FileField = meant(guess);
    // A first and a last name say it better than both in one.
    if (field === "contact" && has("firstName")) field = "lastName";
    if (FITS[field]?.(contents[column]!) === false) return null;
    if (!taken.has(field) || isNote(field)) {
      taken.add(field);
      return field;
    }
    // A second number or address is worth a line in the note.
    if (field === "phone" || field === "email") return "note";
    if (field === "contactPhone" || field === "contactEmail")
      return "contactNote";
    return null;
  });
}

/** Whether a line of the note is understood without the column's name. */
export const speaksForItself = (header: string) => NOTE.test(wordsOf(header));
