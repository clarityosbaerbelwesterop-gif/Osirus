import { z } from "zod";
import { plainText, singleLine } from "./plain-text";
import {
  COVERS,
  TASK_LIMITS,
  TASK_PRIORITIES,
  TASK_STATES,
} from "./task-types";

// What the team routes accept, brought into the form it is stored in.

export { plainText };

/** A name or a title: one line, single spaces. */
export const oneLine = (min: number, max: number) =>
  z.string().transform(singleLine).pipe(z.string().min(min).max(max));

export const manyLines = (min: number, max: number) =>
  z.string().transform(plainText).pipe(z.string().min(min).max(max));

const taskFields = {
  title: oneLine(1, TASK_LIMITS.title),
  detail: manyLines(0, TASK_LIMITS.detail),
  priority: z.enum(TASK_PRIORITIES),
  dueOn: z.iso.date().nullable(),
  assigneeId: z.uuid().nullable(),
  /**
   * The customer it is about. The deal is one of theirs, so both change
   * together: no task keeps a deal of its former customer.
   */
  about: z
    .object({
      customerId: z.uuid(),
      dealId: z.uuid().nullable().default(null),
    })
    .nullable(),
};

export const createTaskSchema = z.object({
  title: taskFields.title,
  detail: taskFields.detail.default(""),
  priority: taskFields.priority.default("normal"),
  dueOn: taskFields.dueOn.default(null),
  assigneeId: taskFields.assigneeId.default(null),
  about: taskFields.about.default(null),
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
