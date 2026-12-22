import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// A run works in slices, and a slice starts with what the last checkpoint
// kept. The worker keeps the keys on its list and drops the rest without a
// word: the engine's session was missing there until December 2026, so every
// four minutes the engine at work was ended and the task began again.
//
// Whoever writes a key to a stage's state has to say here which one it is.

vi.mock("../src/lib/db/client", () => ({
  queryAs: async () => [],
  querySystem: async () => [],
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));

const { DURABLE_STATE_KEYS } = await import("../src/lib/runtime/worker");

/** Gone with its slice on purpose. */
const ONE_SLICE_ONLY = new Set([
  // The charge this slice adds; the settlement takes it (settlement.ts).
  "pendingBudget",
  // Records of a stage that nothing reads again.
  "compute",
  "verificationArtifact",
]);

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** Every `context.state.key = …` under src/lib, with the file that has it. */
function writtenKeys() {
  const written = new Map<string, string>();
  const write =
    /\b(?:context|ctx)\.state(?:\.([A-Za-z]\w*)|\["([^"]+)"\])\s*(?:\?\?=|=(?!=))/g;
  for (const file of sources("src/lib"))
    for (const match of readFileSync(file, "utf8").matchAll(write))
      written.set((match[1] ?? match[2])!, file);
  return written;
}

describe("what a stage writes to the run's state", () => {
  it("reaches the next slice, or is named as belonging to one slice only", () => {
    // Arrange
    const written = writtenKeys();

    // Act
    const lost = [...written].filter(
      ([key]) => !DURABLE_STATE_KEYS.has(key) && !ONE_SLICE_ONLY.has(key),
    );

    // Assert: the scan sees the keys it is about, and none is lost.
    expect([...written.keys()]).toEqual(
      expect.arrayContaining(["engine", "loopState", "answer"]),
    );
    expect(lost).toEqual([]);
  });

  it("never carries a slice's charge into the next slice", () => {
    for (const key of ONE_SLICE_ONLY)
      expect(DURABLE_STATE_KEYS.has(key)).toBe(false);
  });
});
