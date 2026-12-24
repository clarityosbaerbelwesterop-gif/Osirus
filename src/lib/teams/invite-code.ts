import "server-only";
import { createHash, randomInt } from "node:crypto";

// The code of an invitation: sixteen characters that are easy to read out
// and to type (no I, L, O or U), 80 random bits. Only its SHA-256 is
// stored; the code itself is shown once, in the link.

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const LENGTH = 16;

export function newInvitationCode() {
  const letters = Array.from(
    { length: LENGTH },
    () => ALPHABET[randomInt(ALPHABET.length)],
  ).join("");
  return letters.replace(/(.{4})(?=.)/g, "$1-");
}

/**
 * The code as it was made, from what a person typed or pasted: the whole
 * link or only its code, any case, with or without the dashes, and with the
 * letters that look like digits. Null when it cannot be one.
 */
export function readInvitationCode(value: string | null | undefined) {
  const letters = (value ?? "")
    .trim()
    .replace(/^.*\/einladung\//i, "")
    .toUpperCase()
    .replace(/[\s-]+/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (letters.length !== LENGTH) return null;
  return [...letters].every((letter) => ALPHABET.includes(letter))
    ? letters.replace(/(.{4})(?=.)/g, "$1-")
    : null;
}

export function hashInvitationCode(code: string) {
  return createHash("sha256").update(code, "utf8").digest("hex");
}
