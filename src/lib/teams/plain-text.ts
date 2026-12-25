// What people type or paste, as the team hub keeps it. For the server and
// the browser; no imports, so a page can use it without the validator.

/** Control characters Postgres refuses, or nobody typed on purpose. */
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** A name or a title: one line, single spaces. */
export const singleLine = (value: string) =>
  value.replace(CONTROL, "").replace(/\s+/g, " ").trim();

/** A longer text as it is stored: its line breaks, and nothing invisible. */
export const plainText = (value: string) =>
  value.replace(/\r\n?/g, "\n").replace(CONTROL, "").trim();
