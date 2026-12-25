import { listed, nameOf, type Named } from "./task-types";

// A team's customers, the people there, the deals under way and what has
// happened so far, for the server and the browser. No server imports.

export const CUSTOMER_KINDS = ["company", "person"] as const;
export type CustomerKind = (typeof CUSTOMER_KINDS)[number];

export const KIND_LABEL: Record<CustomerKind, string> = {
  company: "Firma",
  person: "Privatkunde",
};

export const CUSTOMER_STATES = ["lead", "customer", "former"] as const;
export type CustomerState = (typeof CUSTOMER_STATES)[number];

export const CUSTOMER_STATE_LABEL: Record<CustomerState, string> = {
  lead: "Interessent",
  customer: "Kunde",
  former: "Ehemalig",
};

export const DEAL_PHASES = ["new", "talking", "offer", "won", "lost"] as const;
export type DealPhase = (typeof DEAL_PHASES)[number];

export const PHASE_LABEL: Record<DealPhase, string> = {
  new: "Neu",
  talking: "Im Gespräch",
  offer: "Angebot",
  won: "Gewonnen",
  lost: "Verloren",
};

/** Settled either way: nothing is expected any more. */
export const isClosed = (phase: DealPhase) =>
  phase === "won" || phase === "lost";

/** What a person writes into the history themselves. */
export const ENTRY_KINDS = ["note", "call", "meeting", "email"] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

export const ENTRY_LABEL: Record<EntryKind, string> = {
  note: "Notiz",
  call: "Anruf",
  meeting: "Treffen",
  email: "E-Mail",
};

/** The longest texts the database takes (migration 052). */
export const CUSTOMER_LIMITS = {
  name: 160,
  jobTitle: 80,
  website: 300,
  email: 254,
  phone: 60,
  city: 120,
  note: 4_000,
  entry: 8_000,
  dealTitle: 160,
  lostReason: 300,
  /** A billion euros, in cents. */
  amountCents: 100_000_000_000,
} as const;

/** The sentence that says what the AI's e-mail is about. */
export const HELP_TOPIC = 300;

/** How many customers one page of the list has. */
export const LISTED_CUSTOMERS = 50;
/** How many deals of a phase are shown at once. */
export const LISTED_DEALS = 50;
/** How many entries of the history are shown at once. */
export const LISTED_ENTRIES = 30;

export type CustomerRow = {
  id: string;
  kind: CustomerKind;
  name: string;
  city: string | null;
  state: CustomerState;
  ownerId: string | null;
  /** Who is there: the one the search found, or the first. */
  contact: string | null;
  openDeals: number;
  /** What the open deals add up to. */
  openCents: number;
};

/** Where the next page of the list begins. */
export type CustomerCursor = { key: string; id: string };

export type CustomerCounts = Record<CustomerState, number>;

export type CustomerView = {
  id: string;
  kind: CustomerKind;
  name: string;
  jobTitle: string | null;
  website: string | null;
  email: string | null;
  phone: string | null;
  city: string | null;
  note: string;
  state: CustomerState;
  ownerId: string | null;
  createdAt: string;
  /** What would go with them, said before they are deleted. */
  entries: number;
  tasks: number;
  deletable: boolean;
};

export type ContactView = {
  id: string;
  name: string;
  jobTitle: string | null;
  email: string | null;
  phone: string | null;
  note: string;
  /** Calls, meetings and e-mails recorded with them; deleted with them. */
  entries: number;
  deletable: boolean;
};

export type DealView = {
  id: string;
  customerId: string;
  customerName: string;
  contactId: string | null;
  title: string;
  amountCents: number | null;
  phase: DealPhase;
  phaseSince: string;
  lostReason: string | null;
  ownerId: string | null;
  /** A calendar day, as 2026-12-24. */
  expectedOn: string | null;
  deletable: boolean;
};

export type PhaseTotal = { count: number; cents: number };
export type PhaseTotals = Record<DealPhase, PhaseTotal>;

/** Somebody who is probably the same as the one being created. */
export type SimilarCustomer = {
  id: string;
  kind: CustomerKind;
  name: string;
  city: string | null;
  /** contact: somebody of the typed name is a contact there. */
  why: "name" | "website" | "email" | "contact";
};

export const SIMILAR_LABEL: Record<SimilarCustomer["why"], string> = {
  name: "gleicher Name",
  website: "gleiche Website",
  email: "gleiche E-Mail",
  contact: "Kontakt mit diesem Namen",
};

// History ---------------------------------------------------------------------

export type HistoryKind =
  | EntryKind
  | "created"
  | "edited"
  | "state"
  | "owner"
  | "contact_added"
  | "contact_deleted"
  | "deal_created"
  | "deal_edited"
  | "deal_phase"
  | "deal_owner"
  | "deal_deleted";

export type CustomerField =
  | "name"
  | "job"
  | "website"
  | "email"
  | "phone"
  | "city"
  | "note"
  | "title"
  | "amount"
  | "expected";

const FIELD_LABEL: Record<CustomerField, string> = {
  name: "den Namen",
  job: "die Funktion",
  website: "die Website",
  email: "die E-Mail",
  phone: "die Telefonnummer",
  city: "den Ort",
  note: "die Notiz",
  title: "den Titel",
  amount: "den Betrag",
  expected: "den Abschluss",
};

export type HistoryEntry = {
  id: string;
  /** Counts up; with the day it says where the next page begins. */
  position: string;
  kind: HistoryKind;
  actor: Named;
  /** The day it is about. */
  happenedOn: string;
  contact: Named;
  deal: { id: string | null; title: string | null };
  from: Named;
  to: Named;
  fromValue: string | null;
  toValue: string | null;
  fields: CustomerField[];
  body: string | null;
  fromAi: boolean;
  createdAt: string;
};

export type HistoryPage = { entries: HistoryEntry[]; more: boolean };

export const isWritten = (kind: HistoryKind): kind is EntryKind =>
  (ENTRY_KINDS as readonly string[]).includes(kind);

/** What happened, to be read after the name of whoever did it. */
export function historyText(entry: HistoryEntry, kind: CustomerKind): string {
  const { actor, contact, deal, from, to } = entry;
  const toSelf = to.id !== null && to.id === actor.id;
  const withWhom = contact.name ? ` mit ${contact.name}` : "";
  const theDeal = `Vorgang „${deal.title ?? ""}“`;
  switch (entry.kind) {
    case "note":
      return entry.fromAi
        ? "hat eine Notiz der KI abgelegt"
        : "hat eine Notiz geschrieben";
    case "call":
      return `hat einen Anruf${withWhom} festgehalten`;
    case "meeting":
      return `hat ein Treffen${withWhom} festgehalten`;
    case "email":
      return `hat eine E-Mail${withWhom} festgehalten`;
    case "created": {
      const what = kind === "company" ? "die Firma" : "den Kunden";
      return to.id === null || toSelf
        ? `hat ${what} angelegt`
        : `hat ${what} angelegt, zuständig ist ${nameOf(to)}`;
    }
    case "edited":
      return `hat ${fieldList(entry.fields)} geändert`;
    case "state":
      return `hat den Stand auf „${CUSTOMER_STATE_LABEL[entry.toValue as CustomerState]}“ gesetzt`;
    case "owner":
      if (to.id === null)
        return `hat die Zuständigkeit entfernt${before(from)}`;
      return toSelf
        ? "ist jetzt zuständig"
        : `hat ${nameOf(to)} die Zuständigkeit gegeben`;
    case "contact_added":
      return `hat ${contact.name ?? "einen Kontakt"} als Kontakt angelegt`;
    case "contact_deleted":
      return "hat einen Kontakt gelöscht";
    case "deal_created":
      return `hat den ${theDeal} angelegt`;
    case "deal_edited":
      return `hat beim ${theDeal} ${fieldList(entry.fields)} geändert`;
    case "deal_phase":
      return `hat den ${theDeal} auf „${PHASE_LABEL[entry.toValue as DealPhase]}“ gesetzt`;
    case "deal_owner":
      if (to.id === null)
        return `hat beim ${theDeal} die Zuständigkeit entfernt${before(from)}`;
      return toSelf
        ? `hat den ${theDeal} übernommen`
        : `hat ${nameOf(to)} den ${theDeal} gegeben`;
    case "deal_deleted":
      return "hat einen Vorgang gelöscht";
  }
}

const fieldList = (fields: readonly CustomerField[]) =>
  listed(fields.map((field) => FIELD_LABEL[field]));

const before = (from: Named) => (from.name ? ` (vorher ${from.name})` : "");
