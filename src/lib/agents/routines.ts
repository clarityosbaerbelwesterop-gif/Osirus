// What a routine is, for the server and the browser. No server imports.

import type { BillingPlan } from "../billing/config";
import type { RoutineCadence, RoutineSchedule } from "./routine-schedule";

/**
 * How many routines a person may have, by plan, paused ones included.
 * Proposal; the owner decides. Every run also goes through the plan's
 * windows, so these numbers bound clutter and surprises, not cost alone.
 */
export const ROUTINE_LIMITS: Record<
  BillingPlan | "owner",
  { routines: number; hourly: boolean }
> = {
  free: { routines: 1, hourly: false },
  pro: { routines: 5, hourly: true },
  developer: { routines: 15, hourly: true },
  ultra_100: { routines: 30, hourly: true },
  ultra_200: { routines: 60, hourly: true },
  // Per seat: everyone in a team has routines of their own.
  team: { routines: 10, hourly: true },
  business: { routines: 20, hourly: true },
  owner: { routines: 60, hourly: true },
};

/**
 * The most one run may use, set on each routine when it is made. An hourly
 * routine runs 14 times a day, so one run is kept to a fraction: at its
 * ceiling it uses about two thirds of a Pro week, and hours without
 * anything new cost far less.
 */
export const RUN_CEILINGS: Record<
  "hourly" | "other",
  { maxCostUsd: number; maxTokens: number }
> = {
  hourly: { maxCostUsd: 0.02, maxTokens: 40_000 },
  other: { maxCostUsd: 0.15, maxTokens: 80_000 },
};

export function runCeilings(cadence: RoutineCadence) {
  return RUN_CEILINGS[cadence === "hourly" ? "hourly" : "other"];
}

export type RoutineStatus =
  /** Working on it now. */
  | "running"
  /** Wrote a message. */
  | "completed"
  /** Looked, found nothing new, wrote nothing. */
  | "quiet"
  /** Left out: the plan's quota was used up. */
  | "skipped"
  /** Its time passed while Osirus could not run it. */
  | "missed"
  | "failed";

export type RoutineView = {
  id: string;
  name: string;
  objective: string;
  schedule: RoutineSchedule;
  scheduleLabel: string;
  /** May look things up on the web. */
  web: boolean;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: RoutineStatus | null;
  /** The thread its messages are in. */
  sessionId: string | null;
};

/** Why a routine was not created or switched on, for the person. */
export const REFUSAL_TEXT = {
  limit:
    "Mehr Routinen sind in deinem Plan nicht enthalten. Lösche eine oder wechsle den Plan.",
  hourly: "Stündliche Routinen gibt es ab dem Plan Pro.",
} as const;

export type RoutineTemplate = {
  id: "morning" | "inbox" | "week" | "own";
  name: string;
  /** One line under the name in the list. */
  hint: string;
  objective: string;
  schedule: Omit<RoutineSchedule, "timeZone">;
  web: boolean;
};

export const ROUTINE_TEMPLATES: readonly RoutineTemplate[] = [
  {
    id: "morning",
    name: "Morgen-Briefing",
    hint: "Werktags um 7:30 Uhr: Mails und Termine auf einen Blick",
    objective:
      "Lies meine neuen Mails seit gestern Abend und meine Termine für heute. Schreib mir eine kurze Übersicht: zuerst, was heute dringend ist, dann die Termine mit Uhrzeit, dann der Rest in einem Satz.",
    schedule: { cadence: "weekdays", time: "07:30" },
    web: false,
  },
  {
    id: "inbox",
    name: "Posteingang vorsortieren",
    hint: "Stündlich von 7 bis 20 Uhr: Antworten als Entwurf",
    objective:
      "Sieh dir die Mails an, die seit dem letzten Mal neu sind. Sag mir, welche eine Antwort brauchen, und bereite für diese je einen Antwortentwurf in meinem Ton vor. Werbung und Benachrichtigungen lässt du weg.",
    schedule: { cadence: "hourly", time: "07:00" },
    web: false,
  },
  {
    id: "week",
    name: "Wochenrückblick",
    hint: "Freitags um 16:00 Uhr: was war, was offen ist",
    objective:
      "Fasse meine Woche zusammen: was erledigt wurde, was offen geblieben ist und was nächste Woche ansteht. Nutze dafür meine Termine, Mails und Aufgaben. Höchstens zehn Punkte.",
    schedule: { cadence: "weekly", weekday: 5, time: "16:00" },
    web: false,
  },
  {
    id: "own",
    name: "",
    hint: "Dein Auftrag, deine Zeit",
    objective: "",
    schedule: { cadence: "weekdays", time: "08:00" },
    web: false,
  },
];
