// Dates and counts as the team hub writes them. No server imports.

const BERLIN = "Europe/Berlin";

/** 24. Dezember 2026 */
export function longDate(iso: string) {
  return new Date(iso).toLocaleDateString("de-DE", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: BERLIN,
  });
}

export const euros = (amount: number) => `${amount.toLocaleString("de-DE")} €`;

export const seatCount = (seats: number) =>
  seats === 1 ? "1 Platz" : `${seats} Plätze`;

/** "3 von 5 Plätzen belegt" */
export const seatUse = (members: number, seats: number) =>
  `${members} von ${seats} ${seats === 1 ? "Platz" : "Plätzen"} belegt`;

/** One or two letters for a person's circle. */
export function initials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters =
    words.length > 1
      ? `${[...words[0]!][0]}${[...words.at(-1)!][0]}`
      : [...(words[0] ?? "?")].slice(0, 1).join("");
  return letters.toUpperCase();
}

/** Today, as the calendar in Germany counts it: 2026-12-24. */
export const today = (now = new Date()) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: BERLIN,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);

// Noon UTC is the same calendar day in Berlin all year.
const noon = (day: string) => new Date(`${day}T12:00:00Z`);

/** A calendar day in words: 24. Dezember 2026, or without the year when it is this one. */
export function dayLabel(day: string, now = new Date()) {
  return noon(day).toLocaleDateString("de-DE", {
    day: "numeric",
    month: "long",
    ...(day.slice(0, 4) === today(now).slice(0, 4)
      ? {}
      : { year: "numeric" as const }),
    timeZone: BERLIN,
  });
}

/** 24. Dezember 2026, 14:05 */
export const momentLabel = (iso: string) =>
  new Date(iso).toLocaleString("de-DE", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: BERLIN,
  });

/** heute, 14:05 · gestern, 09:12 · 24. Dezember, 14:05 */
export function whenLabel(iso: string, now = new Date()) {
  const day = today(new Date(iso));
  const time = new Date(iso).toLocaleTimeString("de-DE", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: BERLIN,
  });
  const name =
    day === today(now)
      ? "heute"
      : day === dayAfter(today(now), -1)
        ? "gestern"
        : dayLabel(day, now);
  return `${name}, ${time}`;
}

/** The day so many days after (or before) this one. */
export const dayAfter = (day: string, days: number) =>
  today(new Date(noon(day).getTime() + days * 86_400_000));

/** When a task is due, seen from today. */
export function dueLabel(dueOn: string, now = new Date()) {
  const day = today(now);
  if (dueOn < day)
    return { text: `Überfällig seit ${dayLabel(dueOn, now)}`, overdue: true };
  if (dueOn === day) return { text: "Heute fällig", overdue: false };
  if (dueOn === dayAfter(day, 1))
    return { text: "Morgen fällig", overdue: false };
  return { text: `Fällig am ${dayLabel(dueOn, now)}`, overdue: false };
}
