// CSV as spreadsheets write and read it. The browser and the server read a
// file with the same code, so what the preview shows is what is stored. No
// imports.

/** What a German spreadsheet writes, what others write, and pasted tables. */
const SEPARATORS = [";", ",", "\t"] as const;

/**
 * The text of a file: UTF-8, or else what Windows programs used to write.
 * Null when it is no text at all, a workbook for example.
 */
export function decodeCsv(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Rows of cells; a line break inside of quotation marks belongs to its cell. */
function records(text: string, separator: string, most = Infinity) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let opened = 0;
  for (let at = 0; at < text.length && rows.length < most; at++) {
    const char = text[at]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[at + 1] === '"') {
        cell += '"';
        at++;
      } else quoted = false;
    } else if (char === '"' && !cell.trim()) {
      cell = "";
      quoted = true;
      opened = rows.length + 1;
    } else if (char === separator) {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[at + 1] === "\n") at++;
      rows.push([...row, cell]);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (row.length || cell) rows.push([...row, cell]);
  return { rows, openQuote: quoted ? opened : null };
}

/** The one that cuts the first lines into the most columns, all alike. */
function separatorOf(text: string) {
  let found: string = SEPARATORS[0];
  let best = 0;
  for (const separator of SEPARATORS) {
    const [header = [], ...rows] = records(text, separator, 20).rows;
    const alike = rows.filter((row) => row.length === header.length).length;
    const score = ((header.length - 1) * (1 + alike)) / (1 + rows.length);
    if (score > best) [found, best] = [separator, score];
  }
  return found;
}

/**
 * The rows of a file, counted as a spreadsheet counts them. openQuote names
 * the row with a quotation mark that never ends: everything after it would
 * be one single cell.
 */
export function parseCsv(text: string): {
  rows: string[][];
  openQuote: number | null;
} {
  const content = text.replace(/^\uFEFF/, "");
  // Some spreadsheets say in a line of its own what separates the cells.
  const said = /^"?sep=([;,\t])"?\r?\n/i.exec(content);
  return said
    ? records(content.slice(said[0].length), said[1]!)
    : records(content, separatorOf(content));
}

// A cell that begins like this is a formula to a spreadsheet, and formulas
// can fetch and send things; the wide signs are those of East Asian keyboards.
// An apostrophe in front makes it a text; one more where there is one
// already, so that reading it back returns what it was.
const FORMULA = /^'*[=+\-@＝＋－＠\t\r\n]/;

/** One line of a file, with its line break. */
export const csvLine = (cells: readonly string[]) =>
  `${cells.map(cellText).join(";")}\r\n`;

function cellText(value: string) {
  const text = FORMULA.test(value) ? `'${value}` : value;
  return /[";,\r\n\t]|^\s|\s$/.test(text)
    ? `"${text.replaceAll('"', '""')}"`
    : text;
}

/** What stood in a cell before it was made safe for a spreadsheet. */
export const cellValue = (cell: string) =>
  cell.startsWith("'") && FORMULA.test(cell) ? cell.slice(1) : cell;
