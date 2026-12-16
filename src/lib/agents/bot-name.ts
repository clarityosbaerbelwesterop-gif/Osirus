// A bot's name is what a person typed. The database keeps that string.
// The screen never shows a string that is not a name.
//
// Production (osirus-ai.com, 2026-12) showed a bot called `7:€&:€;&;€;&`.
// Nothing in creation copies the name from another column (model id, prompt,
// orb seed): the value is stored as submitted and rendered as stored. That
// alphabet — a digit, colons, the euro sign, ampersands and semicolons — is
// what is left when a label of numeric character references is decoded with
// the Windows-1252 euro mapping (byte 0x80 / &#128; → €) and the "#" and
// digits of the references are gone. There is no decoder on this path that
// does that, so the string was accepted as submitted. Creation now refuses
// it. Display substitutes a fallback and does not write the row back.

const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/g;
const NAMED = /[\p{L}\p{Extended_Pictographic}]/u;

/** Shown wherever a stored name cannot be read as a name. Not written back. */
export const BOT_NAME_FALLBACK = "Unbenannter Bot";

// Unicode code points that Windows-1252 maps onto bytes 0x80–0x9F, so a
// string that was UTF-8 read as CP1252 can be turned back into bytes.
const CP1252_BYTE = new Map<number, number>([
  [0x20ac, 0x80],
  [0x201a, 0x82],
  [0x0192, 0x83],
  [0x201e, 0x84],
  [0x2026, 0x85],
  [0x2020, 0x86],
  [0x2021, 0x87],
  [0x02c6, 0x88],
  [0x2030, 0x89],
  [0x0160, 0x8a],
  [0x2039, 0x8b],
  [0x0152, 0x8c],
  [0x017d, 0x8e],
  [0x2018, 0x91],
  [0x2019, 0x92],
  [0x201c, 0x93],
  [0x201d, 0x94],
  [0x2022, 0x95],
  [0x2013, 0x96],
  [0x2014, 0x97],
  [0x02dc, 0x98],
  [0x2122, 0x99],
  [0x0161, 0x9a],
  [0x203a, 0x9b],
  [0x0153, 0x9c],
  [0x017e, 0x9e],
  [0x0178, 0x9f],
]);

function stripControls(value: string) {
  return value.replace(CONTROLS, "");
}

/**
 * UTF-8 that was read as Latin-1/CP1252 ("MÃ¼ller" → "Müller").
 * Returned unchanged when the bytes are not valid UTF-8 or the result is
 * not more name-like than the input. Never invents a name.
 */
export function repairMojibake(value: string) {
  if (!/[ÃÂðŸ¤]/.test(value) && !value.includes("€")) return value;
  const bytes = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0xff) {
      bytes[index] = code;
      continue;
    }
    const byte = CP1252_BYTE.get(code);
    if (byte === undefined) return value;
    bytes[index] = byte;
  }
  try {
    const repaired = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (repaired === value || repaired.includes("\uFFFD")) return value;
    if (!NAMED.test(repaired)) return value;
    return repaired;
  } catch {
    return value;
  }
}

/** The name to store, or null when it is not a name. Does not touch the database. */
export function acceptBotName(raw: string): string | null {
  const name = repairMojibake(stripControls(raw)).normalize("NFC").trim();
  if (name.length < 1 || name.length > 80) return null;
  if (!NAMED.test(name)) return null;
  return name;
}

/** What the screen shows. A stored string that is not a name becomes the fallback. */
export function displayBotName(stored: string | null | undefined) {
  return acceptBotName(stored ?? "") ?? BOT_NAME_FALLBACK;
}

export const MAX_GROUP_BOTS = 12;

/**
 * Bots a new group chat selects up front. A stored name that is not a name
 * is shown as "Unbenannter Bot" and is not included until the person picks
 * it: otherwise deselecting the named bots still sent the unreadable one.
 */
export function defaultGroupBotIds(
  bots: ReadonlyArray<{ id: string; name: string | null; status: string }>,
) {
  return bots
    .filter((bot) => bot.status === "active" && acceptBotName(bot.name ?? ""))
    .slice(0, MAX_GROUP_BOTS)
    .map((bot) => bot.id);
}
