// Dates and counts as the team hub writes them. No server imports.

/** 24. Dezember 2026 */
export function longDate(iso: string) {
  return new Date(iso).toLocaleDateString("de-DE", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Europe/Berlin",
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
