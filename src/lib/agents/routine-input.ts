import { z } from "zod";
import { isTimeZone, type RoutineSchedule } from "./routine-schedule";

// What the browser may send for a routine.

const scheduleSchema = z
  .object({
    cadence: z.enum(["hourly", "daily", "weekdays", "weekly"]),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    weekday: z.number().int().min(0).max(6).optional(),
    timeZone: z.string().max(64).refine(isTimeZone),
  })
  .refine((value) => value.cadence !== "weekly" || value.weekday !== undefined)
  .transform(({ weekday, ...value }): RoutineSchedule =>
    value.cadence === "weekly" ? { ...value, weekday } : value,
  );

const fields = {
  name: z.string().trim().min(1).max(80),
  objective: z.string().trim().min(1).max(2_000),
  schedule: scheduleSchema,
  web: z.boolean(),
};

export const createRoutineSchema = z.object(fields);

export const changeRoutineSchema = z.object({
  name: fields.name.optional(),
  objective: fields.objective.optional(),
  schedule: fields.schedule.optional(),
  web: fields.web.optional(),
  enabled: z.boolean().optional(),
});
