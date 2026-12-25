import { CUSTOMER_LIMITS } from "./customer-types";
import { singleLine } from "./plain-text";

// Addresses and amounts as people type them, brought into the form they are
// stored in. The forms, the file import and the routes read them the same
// way; what cannot be read is null, never a guess.

function parsed(address: string) {
  try {
    return new URL(address);
  } catch {
    return null;
  }
}

/** "muster.de" and "https://www.muster.de/" as an address one can open. */
export function webAddress(text: string): string | null {
  const typed = singleLine(text);
  if (!typed || /\s/.test(typed)) return null;
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed)
    ? typed
    : `https://${typed}`;
  const url = parsed(full);
  if (!url || !/^https?:$/.test(url.protocol)) return null;
  // A name without a dot is a word, not a place on the web; and nobody's
  // sign-in belongs into an address the whole team can click.
  if (!/^[^.]+(\.[^.]+)+$/.test(url.hostname)) return null;
  if (url.username || url.password) return null;
  // The parser turns müller.de into xn--mller-kva.de, which nobody knows
  // their customer by.
  const host =
    /^https?:\/\/([\p{L}\p{N}.-]+(?::\d+)?)(?=$|[/?#])/iu.exec(full)?.[1] ??
    url.host;
  const path = url.pathname === "/" ? "" : url.pathname;
  const address = `${url.protocol}//${host.toLowerCase()}${path}${url.search}${url.hash}`;
  return address.length <= CUSTOMER_LIMITS.website ? address : null;
}

/** How a website is shown: muster.de/kontakt */
export const webLabel = (address: string) =>
  address.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");

/** An e-mail address in small letters, as every mailbox reads it. */
export function mailAddress(text: string): string | null {
  const typed = singleLine(text).toLowerCase();
  return /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:".]{2,}$/.test(typed) &&
    typed.length <= CUSTOMER_LIMITS.email
    ? typed
    : null;
}

/**
 * The link that writes to somebody. Encoded, because "?" and "&" would add a
 * subject or another receiver, and an address can come from a file.
 */
export const mailLink = (address: string) =>
  `mailto:${encodeURIComponent(address).replaceAll("%40", "@")}`;

/**
 * What a phone dials, or null when the text is not one number: two numbers in
 * a field, or a remark, are shown as they are and not dialled.
 */
export function phoneLink(text: string): string | null {
  // "+49 (0)221 12-34": the zero in brackets is left out after the country.
  const typed = text.replace(/\(0\)/g, "").replace(/[\s()/.-]/g, "");
  return /^(\+|00)?\d{3,15}$/.test(typed) ? `tel:${typed}` : null;
}

/**
 * An amount in euros as cents: "12.500", "12.500,50 €", "12500,5", also
 * "12500.50". What could be read in two ways ("12,500") is no amount.
 */
export function centsOf(text: string): number | null {
  const typed = text
    .trim()
    .replace(/(€|eur|euro)$/i, "")
    .replace(/\s/g, "");
  const german = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/.exec(typed);
  const english = /^(\d{1,3}(?:,\d{3})+|\d+)\.(\d{1,2})$/.exec(typed);
  const [, whole, part = ""] = german ?? english ?? [];
  if (whole === undefined) return null;
  const cents = Number(whole.replace(/[.,]/g, "") + part.padEnd(2, "0"));
  return cents <= CUSTOMER_LIMITS.amountCents ? cents : null;
}

const amount = (cents: number, options: Intl.NumberFormatOptions) =>
  (cents / 100).toLocaleString("de-DE", {
    // 12.500 €, but 12.500,50 €
    minimumFractionDigits: cents % 100 ? 2 : 0,
    maximumFractionDigits: 2,
    ...options,
  });

/** 12.500 € · 12.500,50 € */
export const euroLabel = (cents: number) =>
  amount(cents, { style: "currency", currency: "EUR" });

/** The amount as it stands in a field to be changed: 12.500,50 */
export const amountText = (cents: number | null) =>
  cents === null ? "" : amount(cents, {});
