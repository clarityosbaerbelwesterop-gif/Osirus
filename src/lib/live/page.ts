import { z } from "zod";

// What the program on the machine reports about a page. The words in it come
// from the page: they are shown and compared, never followed.

const words = (max: number) => z.string().transform((s) => s.slice(0, max));

const field = z.object({
  label: words(80),
  value: words(200),
  /** What only the person types: Osirus is never told the value. */
  secret: z.enum(["password", "code", "card"]).nullable(),
  filled: z.boolean(),
  /** Typed in this session, by Osirus or by the person. */
  typed: z.boolean(),
});

const form = z.object({
  /** "none": fields outside every form. "": a form that names no method. */
  method: z.enum(["get", "post", "dialog", "none", ""]),
  to: words(200),
  search: z.boolean(),
  inputs: z.number(),
  fields: z.array(field).max(20),
  asksSecret: z.boolean(),
});

const element = z.object({
  tag: words(40),
  type: words(20),
  role: words(20),
  text: words(160),
  label: words(120),
  near: words(110),
  href: words(500),
  /** A link that is no plain way to another page. */
  scripted: z.boolean(),
  submits: z.boolean(),
  editable: z.boolean(),
  multiline: z.boolean(),
  secret: z.enum(["password", "code", "card"]).nullable(),
  value: words(100),
  filled: z.boolean(),
  upload: z.boolean(),
  cookie: z.boolean(),
  off: z.boolean(),
  on: z.boolean(),
  opens: z.boolean(),
  options: z.array(words(60)).max(40),
  own: z.boolean(),
  /** False: plain text or a picture that nothing on the page reacts to. */
  acts: z.boolean().default(true),
  site: words(120),
  mark: words(16),
  spot: words(16),
  load: words(16),
});

const placed = element.extend({
  n: z.number().int(),
  x: z.number(),
  y: z.number(),
  left: z.number(),
  top: z.number(),
  w: z.number(),
  h: z.number(),
  form: z.number().int(),
});

const whole = element.extend({ form });

export const reply = z.object({
  status: z.enum([
    "ok",
    "moved",
    "held",
    "failed",
    "unreachable",
    "secret",
    "stale",
  ]),
  /** A request the page made that was stopped before it left. */
  held: z
    .object({ kind: z.enum(["form", "change", "data"]), host: words(200) })
    .nullish(),
  /** A question the page asked in a window of its own; answered with no. */
  asked: words(300).nullish(),
  notes: z.array(words(320)).max(8).default([]),
  image: z
    .string()
    .max(3_000_000)
    .regex(/^[A-Za-z0-9+/=]+$/)
    .optional(),
  same: z.boolean().optional(),
  /** Pictures are counted: a later one never gives way to an earlier one. */
  shot: z.number().int().default(0),
  hash: words(16).default(""),
  width: z.number().default(0),
  height: z.number().default(0),
  url: words(2048).default(""),
  title: words(200).default(""),
  tabs: z.number().default(1),
  field: z
    .object({
      secret: z.enum(["password", "code", "card"]).nullable(),
      multiline: z.boolean(),
      type: words(20),
    })
    .nullish(),
  choices: z.array(words(60)).max(40).optional(),
  elements: z.array(placed).max(100).optional(),
  forms: z.array(form).max(200).optional(),
  words: words(3000).optional(),
  top: z.number().optional(),
  more: z.number().optional(),
  focus: whole.nullish(),
  /** The answer to "inspect": what lies under this point. */
  target: whole.nullish(),
  ms: z.object({ act: z.number(), show: z.number() }).optional(),
});

export type Reply = z.infer<typeof reply>;
export type PageForm = z.infer<typeof form>;
export type PageField = z.infer<typeof field>;
/** An element with the form it belongs to: what the check looks at. */
export type Element = z.infer<typeof whole>;
export type PlacedElement = z.infer<typeof placed>;

/** One look at the page: what Osirus decides from. */
export type Page = {
  url: string;
  title: string;
  width: number;
  height: number;
  elements: PlacedElement[];
  forms: PageForm[];
  words: string;
  top: number;
  more: number;
  focus: Element | null;
  tabs: number;
};

export function pageOf(answer: Reply): Page | null {
  if (!answer.elements || !answer.forms) return null;
  return {
    url: answer.url,
    title: answer.title,
    width: answer.width,
    height: answer.height,
    elements: answer.elements,
    forms: answer.forms,
    words: answer.words ?? "",
    top: answer.top ?? 0,
    more: answer.more ?? 0,
    focus: answer.focus ?? null,
    tabs: answer.tabs,
  };
}

const NO_FORM: PageForm = {
  method: "none",
  to: "",
  search: false,
  inputs: 0,
  fields: [],
  asksSecret: false,
};

export function elementOf(page: Page, placedAt: PlacedElement): Element {
  return { ...placedAt, form: page.forms[placedAt.form] ?? NO_FORM };
}

export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};
