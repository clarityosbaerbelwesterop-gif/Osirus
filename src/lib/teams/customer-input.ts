import { z } from "zod";
import { FILE_FIELDS } from "./customer-columns";
import { MOST_BYTES } from "./customer-file";
import {
  CUSTOMER_LIMITS,
  CUSTOMER_STATES,
  DEAL_PHASES,
  ENTRY_KINDS,
  HELP_TOPIC,
} from "./customer-types";
import { mailAddress, webAddress } from "./customer-values";
import { manyLines, oneLine } from "./input";
import { singleLine } from "./plain-text";

// What the customer routes accept, brought into the form it is stored in.

/** One line that may be left empty. */
const maybeLine = (max: number) =>
  oneLine(0, max)
    .transform((text) => text || null)
    .nullable();

/** Something typed that has to be readable, or nothing at all. */
const maybe = (read: (text: string) => string | null) =>
  z
    .string()
    .max(1_000)
    .transform((text, context) => {
      const typed = singleLine(text);
      if (!typed) return null;
      const value = read(typed);
      if (value !== null) return value;
      context.addIssue({ code: "custom", message: "not readable" });
      return z.NEVER;
    })
    .nullable();

/** A day somebody means: a slip like the year 0202 is no day. */
const calendarDay = z.iso
  .date()
  .refine((day) => day >= "2000-01-01" && day < "2100-01-01");

const someChange = (change: object) =>
  Object.values(change).some((one) => one !== undefined);

const customerFields = {
  name: oneLine(1, CUSTOMER_LIMITS.name),
  jobTitle: maybeLine(CUSTOMER_LIMITS.jobTitle),
  website: maybe(webAddress),
  email: maybe(mailAddress),
  phone: maybeLine(CUSTOMER_LIMITS.phone),
  city: maybeLine(CUSTOMER_LIMITS.city),
  note: manyLines(0, CUSTOMER_LIMITS.note),
  state: z.enum(CUSTOMER_STATES),
  ownerId: z.uuid().nullable(),
};

const newCustomer = {
  name: customerFields.name,
  email: customerFields.email.default(null),
  phone: customerFields.phone.default(null),
  city: customerFields.city.default(null),
  note: customerFields.note.default(""),
  state: customerFields.state.default("lead"),
  ownerId: customerFields.ownerId.default(null),
};

export const createCustomerSchema = z.discriminatedUnion("kind", [
  z.object({
    ...newCustomer,
    kind: z.literal("company"),
    website: customerFields.website.default(null),
  }),
  z.object({
    ...newCustomer,
    kind: z.literal("person"),
    jobTitle: customerFields.jobTitle.default(null),
  }),
]);

export const changeCustomerSchema = z
  .object(customerFields)
  .partial()
  .refine(someChange);

const searchText = oneLine(0, CUSTOMER_LIMITS.name).default("");

export const listCustomersSchema = z.object({
  search: searchText,
  state: z.enum(CUSTOMER_STATES).nullable().default(null),
  mine: z.boolean().default(false),
  after: z
    .object({ key: z.string().max(1_000), id: z.uuid() })
    .nullable()
    .default(null),
});

export const similarCustomersSchema = z.object({
  name: searchText,
  /** Half typed is no address yet, and no reason to refuse the question. */
  website: z.string().max(1_000).transform(webAddress).default(null),
  email: z.string().max(1_000).transform(mailAddress).default(null),
});

const contactFields = {
  name: customerFields.name,
  jobTitle: customerFields.jobTitle,
  email: customerFields.email,
  phone: customerFields.phone,
  note: customerFields.note,
};

export const createContactSchema = z.object({
  name: contactFields.name,
  jobTitle: contactFields.jobTitle.default(null),
  email: contactFields.email.default(null),
  phone: contactFields.phone.default(null),
  note: contactFields.note.default(""),
});

export const changeContactSchema = z
  .object(contactFields)
  .partial()
  .refine(someChange);

const dealFields = {
  title: oneLine(1, CUSTOMER_LIMITS.dealTitle),
  amountCents: z.int().min(0).max(CUSTOMER_LIMITS.amountCents).nullable(),
  phase: z.enum(DEAL_PHASES),
  /** Why it was lost: said together with the phase, and only then. */
  lostReason: oneLine(1, CUSTOMER_LIMITS.lostReason).nullable(),
  ownerId: z.uuid().nullable(),
  contactId: z.uuid().nullable(),
  expectedOn: calendarDay.nullable(),
};

const reasoned = (deal: { phase?: string; lostReason?: string | null }) =>
  (deal.phase === "lost") === Boolean(deal.lostReason);

export const createDealSchema = z
  .object({
    title: dealFields.title,
    amountCents: dealFields.amountCents.default(null),
    phase: dealFields.phase.default("new"),
    lostReason: dealFields.lostReason.default(null),
    ownerId: dealFields.ownerId.default(null),
    contactId: dealFields.contactId.default(null),
    expectedOn: dealFields.expectedOn.default(null),
  })
  .refine(reasoned);

export const changeDealSchema = z
  .object(dealFields)
  .partial()
  .refine(someChange)
  .refine(reasoned);

/** From the address: ?phase=offer&mine=1&limit=100 */
export const listDealsSchema = z.object({
  phase: dealFields.phase,
  mine: z
    .literal("1")
    .nullable()
    .transform((mine) => mine !== null),
  limit: z.coerce.number().int().min(1).max(500),
});

/** Where the history goes on, from the address. */
export const olderEntriesSchema = z.object({
  day: z.iso.date(),
  position: z.string().regex(/^\d{1,18}$/),
});

export const entrySchema = z
  .object({
    kind: z.enum(ENTRY_KINDS),
    body: manyLines(1, CUSTOMER_LIMITS.entry),
    happenedOn: calendarDay,
    contactId: z.uuid().nullable().default(null),
    /** A draft of the AI that a person read and kept. */
    fromAi: z.boolean().default(false),
  })
  .refine((entry) => !entry.fromAi || entry.kind === "note");

/** A file as it was read in the browser, and what its columns are. */
export const importSchema = z.object({
  /** Names this attempt: sent again, it changes nothing. */
  key: z.uuid(),
  text: z.string().max(MOST_BYTES),
  columns: z.array(z.enum(FILE_FIELDS).nullable()).max(1_000),
  state: customerFields.state.nullable(),
  ownerId: customerFields.ownerId,
});

/** What the AI should write: a summary, or an e-mail about one thing. */
export const helpSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("summary") }),
  z.object({
    kind: z.literal("email"),
    topic: oneLine(1, HELP_TOPIC),
    contactId: z.uuid().nullable().default(null),
  }),
]);
