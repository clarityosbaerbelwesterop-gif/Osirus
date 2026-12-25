import { z } from "zod";
import {
  COVERS,
  TASK_LIMITS,
  TASK_PRIORITIES,
  TASK_STATES,
} from "./task-types";

// What the team routes accept, brought into the form it is stored in.

/** Control characters Postgres refuses, or nobody typed on purpose. */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** A name or a title: one line, single spaces. */
export const oneLine = (min: number, max: number) =>
  z
    .string()
    .transform((value) =>
      value.replace(CONTROL, "").replace(/\s+/g, " ").trim(),
    )
    .pipe(z.string().min(min).max(max));

/** A longer text as it is stored: its line breaks, and nothing invisible. */
export const plainText = (value: string) =>
  value.replace(/\r\n?/g, "\n").replace(CONTROL, "").trim();

export const manyLines = (min: number, max: number) =>
  z.string().transform(plainText).pipe(z.string().min(min).max(max));

const taskFields = {
  title: oneLine(1, TASK_LIMITS.title),
  detail: manyLines(0, TASK_LIMITS.detail),
  priority: z.enum(TASK_PRIORITIES),
  dueOn: z.iso.date().nullable(),
  assigneeId: z.uuid().nullable(),
};

export const createTaskSchema = z.object({
  title: taskFields.title,
  detail: taskFields.detail.default(""),
  priority: taskFields.priority.default("normal"),
  dueOn: taskFields.dueOn.default(null),
  assigneeId: taskFields.assigneeId.default(null),
  /** The message in a channel it is made from. */
  messageId: z.uuid().nullable().default(null),
});

export const changeTaskSchema = z
  .object({ ...taskFields, state: z.enum(TASK_STATES) })
  .partial()
  .refine((change) => Object.values(change).some((one) => one !== undefined));

export const commentSchema = z.object({
  body: manyLines(1, TASK_LIMITS.comment),
});

export const awaySchema = z.object({
  until: z.iso.date(),
  cover: z.enum(COVERS),
  colleagueId: z.uuid().nullable().default(null),
});
