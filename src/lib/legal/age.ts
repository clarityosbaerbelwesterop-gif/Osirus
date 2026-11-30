// Age verification (owner's request 2026-11-30: "eine Age Verification am
// Anfang, wo man das angeben muss"). Osirus is for people of 18 and over
// (AGB § 4, privacy policy § 25). Everyone states a date of birth before the
// first use: on the e-mail sign-up form, and on the consent page for GitHub
// sign-ups and for accounts made before this check. Only the confirmation
// "18 or over" is stored (osirus.legal_acceptances, document "age"), never
// the date itself: the date is needed for the decision, not afterwards.

export const MINIMUM_AGE = 18;

/** The stored confirmation's version: the rule and the day it began. */
export const AGE_CONFIRMATION_VERSION = "18+ 2026-11-30";

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Today's calendar date in Germany, as [year, month, day]. */
function berlinToday(now: Date): [number, number, number] {
  const text = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Berlin",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const [year, month, day] = text.split("-").map(Number);
  return [year!, month!, day!];
}

/**
 * Full years of age on `now` (German calendar day) for a date of birth
 * "YYYY-MM-DD". Null for anything that is not a real past date within 130
 * years.
 */
export function ageOn(birthDate: string, now: Date = new Date()) {
  const match = ISO_DATE.exec(birthDate.trim());
  if (!match) return null;
  const [year, month, day] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  )
    return null;
  const [todayYear, todayMonth, todayDay] = berlinToday(now);
  let age = todayYear - year;
  if (todayMonth < month || (todayMonth === month && todayDay < day)) age -= 1;
  if (age < 0 || age > 130) return null;
  return age;
}

export const AGE_MISSING_ERROR = "Bitte gib dein Geburtsdatum an.";
export const AGE_UNDER_MINIMUM_ERROR =
  "Osirus ist erst ab 18 Jahren nutzbar. Ein Konto kann nicht eingerichtet werden.";

/** Null when the date of birth shows 18 or over; else what to tell them. */
export function ageError(birthDate: unknown, now: Date = new Date()) {
  if (typeof birthDate !== "string" || !birthDate.trim())
    return AGE_MISSING_ERROR;
  const age = ageOn(birthDate, now);
  if (age === null) return AGE_MISSING_ERROR;
  return age < MINIMUM_AGE ? AGE_UNDER_MINIMUM_ERROR : null;
}

/** The latest date of birth that is 18 today ("YYYY-MM-DD"), for the picker. */
export function latestAdultBirthDate(now: Date = new Date()) {
  const [year, month, day] = berlinToday(now);
  // 29 February in a year without one: the person turns 18 on 1 March.
  const date = new Date(Date.UTC(year - MINIMUM_AGE, month - 1, day));
  return date.toISOString().slice(0, 10);
}
