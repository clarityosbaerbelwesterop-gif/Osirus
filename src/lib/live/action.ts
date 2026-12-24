import { z } from "zod";
import type { Page, PlacedElement } from "./page";

// What the model may answer: exactly one next step, in exactly this form.
// Everything else is refused, whatever a page has talked it into.

const remember = z.string().trim().min(1).max(300).optional();
/** The model's own warning that this step has consequences. */
const final = z.boolean().optional();
const place = {
  element: z.number().int().min(1).max(100).optional(),
  x: z.number().int().min(0).max(4095).optional(),
  y: z.number().int().min(0).max(4095).optional(),
};
const onePlace = (value: { element?: number; x?: number; y?: number }) =>
  value.element === undefined
    ? value.x !== undefined && value.y !== undefined
    : value.x === undefined && value.y === undefined;
const EITHER = { message: "give either element, or x and y" };

export const OSIRUS_KEYS = [
  "Enter",
  "Tab",
  "Escape",
  "Backspace",
  "ArrowDown",
  "ArrowUp",
  "ArrowLeft",
  "ArrowRight",
] as const;

export const HANDOVER_REASONS = [
  "password",
  "code",
  "captcha",
  "payment",
  "other",
] as const;
export type HandoverReason = (typeof HANDOVER_REASONS)[number];

export const stepSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("open"),
    url: z
      .string()
      .max(2048)
      .regex(/^https?:\/\/[^\s]+$/i),
    final,
    remember,
  }),
  z
    .strictObject({ action: z.literal("click"), ...place, final, remember })
    .refine(onePlace, EITHER),
  z
    .strictObject({
      action: z.literal("type"),
      ...place,
      text: z.string().min(1).max(1000),
      enter: z.boolean().optional(),
      final,
      remember,
    })
    .refine(onePlace, EITHER),
  z.strictObject({
    action: z.literal("select"),
    element: z.number().int().min(1).max(100),
    option: z.string().min(1).max(120),
    final,
    remember,
  }),
  z.strictObject({
    action: z.literal("key"),
    key: z.enum(OSIRUS_KEYS),
    final,
    remember,
  }),
  z.strictObject({
    action: z.literal("scroll"),
    direction: z.enum(["down", "up"]),
    element: z.number().int().min(1).max(100).optional(),
    remember,
  }),
  z.strictObject({ action: z.literal("back"), remember }),
  z.strictObject({
    action: z.literal("wait"),
    seconds: z.number().min(1).max(5),
    remember,
  }),
  z.strictObject({
    action: z.literal("ask"),
    question: z.string().trim().min(1).max(400),
    remember,
  }),
  z.strictObject({
    action: z.literal("handover"),
    reason: z.enum(HANDOVER_REASONS),
    remember,
  }),
  z.strictObject({
    action: z.literal("done"),
    result: z.string().trim().min(1).max(1200),
    remember,
  }),
]);

export type Step = z.infer<typeof stepSchema>;

/** The element a step names. Null: a bare point of the picture. */
export function elementFor(step: Step, page: Page): PlacedElement | null {
  if (!("element" in step) || step.element === undefined) return null;
  return page.elements.find((e) => e.n === step.element) ?? null;
}

/**
 * Why a well-formed step does not fit the page it was made for, in words for
 * the model's one correction. Null when it fits.
 */
export function misfit(step: Step, page: Page | null): string | null {
  if (!page)
    return ["open", "ask", "done"].includes(step.action)
      ? null
      : "No page is open yet. Start with open.";
  if ("element" in step && step.element !== undefined) {
    const element = elementFor(step, page);
    if (!element) return `There is no element ${step.element} on this page.`;
    if (element.off && step.action !== "scroll")
      return `Element ${step.element} is disabled right now.`;
    if (step.action === "click" && element.upload)
      return "Files cannot be uploaded here. Tell the person with ask or done.";
    if (step.action === "type" && !element.editable)
      return `Element ${step.element} is not a text field.`;
    if (step.action === "select" && element.tag !== "select")
      return `Element ${step.element} is not a native list. Open it with click.`;
  }
  if (
    "x" in step &&
    step.x !== undefined &&
    step.y !== undefined &&
    (step.x >= page.width || step.y >= page.height)
  )
    return `The picture is only ${page.width} by ${page.height}.`;
  return null;
}

/** What the person does while holding the controls. */
export const PERSON_KEYS = [
  ...OSIRUS_KEYS,
  "Delete",
  "Home",
  "End",
  "PageDown",
  "PageUp",
  "Space",
  "Control+a",
  "Control+z",
] as const;

const point = {
  x: z.number().int().min(0).max(4095),
  y: z.number().int().min(0).max(4095),
};
/** Yes to questions the page asked in windows of its own, word for word. */
const accept = z.array(z.string().max(300)).max(5).optional();

export const personSchema = z.discriminatedUnion("do", [
  z.strictObject({ do: z.literal("look") }),
  z.strictObject({
    do: z.literal("click"),
    ...point,
    count: z.number().int().min(1).max(3).optional(),
    accept,
  }),
  z.strictObject({ do: z.literal("text"), text: z.string().min(1).max(2000) }),
  z.strictObject({ do: z.literal("key"), key: z.enum(PERSON_KEYS), accept }),
  z.strictObject({
    do: z.literal("scroll"),
    ...point,
    delta: z.number().int().min(-2000).max(2000),
  }),
  z.strictObject({
    do: z.literal("select"),
    ...point,
    option: z.string().min(1).max(120),
    accept,
  }),
  z.strictObject({
    do: z.literal("open"),
    url: z
      .string()
      .max(2048)
      .regex(/^https?:\/\/[^\s]+$/i),
  }),
  z.strictObject({ do: z.literal("back") }),
]);
export type PersonInput = z.infer<typeof personSchema>;
