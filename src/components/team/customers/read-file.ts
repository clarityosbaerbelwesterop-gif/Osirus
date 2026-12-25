import { decodeCsv } from "@/lib/teams/csv";
import {
  MOST_BYTES,
  openCustomerFile,
  type CustomerFile,
} from "@/lib/teams/customer-file";

export type ChosenFile = {
  /** Tells one choice from the next, also of the same file. */
  id: string;
  name: string;
  text: string;
  file: CustomerFile;
};

/** For what is sent along with the text of a file. */
const ROOM = 50_000;

/** What somebody picked, or a sentence about why it cannot be used. */
export async function readFile(
  picked: File,
): Promise<ChosenFile | { problem: string }> {
  const tooLarge = {
    problem: "Diese Datei ist zu groß. Teile sie auf mehrere kleinere auf.",
  };
  if (picked.size > MOST_BYTES) return tooLarge;
  const bytes = await picked.arrayBuffer().catch(() => null);
  if (!bytes)
    return {
      problem: "Diese Datei ließ sich nicht öffnen. Wähl sie noch einmal aus.",
    };
  const text = decodeCsv(new Uint8Array(bytes));
  if (text === null)
    return {
      problem:
        "Das ist keine CSV-Datei. Öffne sie in deinem Tabellenprogramm und speichere sie dort als CSV.",
    };
  // As it travels: umlauts and quotation marks take more room on the way.
  if (new Blob([JSON.stringify(text)]).size > MOST_BYTES - ROOM)
    return tooLarge;
  const file = openCustomerFile(text);
  return "problem" in file
    ? file
    : { id: crypto.randomUUID(), name: picked.name, text, file };
}
