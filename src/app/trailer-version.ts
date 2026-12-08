import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The files the landing page's trailer loads, from public/trailer. */
export const TRAILER_FILES = [
  "osirus-trailer.webm",
  "osirus-trailer.mp4",
  "osirus-trailer-poster.jpg",
  "osirus-trailer.de.vtt",
] as const;

/**
 * A short hash of the trailer's files, taken when the app is built
 * (next.config.ts). The landing page loads each file as ?v=<version>, so a
 * re-recorded trailer is a new URL. Before, a re-recording replaced the files
 * under the same URLs, and a browser that kept parts of the old video showed
 * "video not available" until its cache was cleared (customer, 8 Dec 2026).
 */
export function trailerVersion(
  dir: string = join(process.cwd(), "public", "trailer"),
): string {
  const hash = createHash("sha256");
  for (const file of TRAILER_FILES) {
    let content: Buffer | null;
    try {
      content = readFileSync(join(dir, file));
    } catch {
      content = null;
    }
    // Name and length before the bytes: different files never hash alike.
    hash.update(`${file}:${content ? content.length : "missing"}\n`);
    if (content) hash.update(content);
  }
  return hash.digest("hex").slice(0, 12);
}
