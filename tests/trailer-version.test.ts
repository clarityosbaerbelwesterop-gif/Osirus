import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import config from "../next.config";
import { TRAILER_FILES, trailerVersion } from "../src/app/trailer-version";

// Customer report 2026-12-08: the re-recorded trailer replaced the old files
// under the same URLs, and a returning visitor's browser could not play it
// until the cache was cleared. The page now loads the files under a version
// taken from their content, and only that version is kept for long.
describe("trailer version", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "osirus-trailer-"));
    for (const file of TRAILER_FILES) writeFileSync(join(dir, file), file);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("stays the same while the files stay the same", () => {
    // Act
    const first = trailerVersion(dir);
    const again = trailerVersion(dir);

    // Assert
    expect(first).toMatch(/^[0-9a-f]{12}$/);
    expect(again).toBe(first);
  });

  it("changes when any one of the trailer's files changes", () => {
    // Arrange
    const versions = new Set([trailerVersion(dir)]);

    for (const file of TRAILER_FILES) {
      // Act
      writeFileSync(join(dir, file), `${file} re-recorded`);
      versions.add(trailerVersion(dir));
      writeFileSync(join(dir, file), file);
    }

    // Assert
    expect(versions.size).toBe(TRAILER_FILES.length + 1);
  });

  it("changes when a file is gone, even against one that reads missing", () => {
    // Arrange
    const before = trailerVersion(dir);
    writeFileSync(join(dir, TRAILER_FILES[0]), "missing");
    const reads = trailerVersion(dir);

    // Act
    unlinkSync(join(dir, TRAILER_FILES[0]));
    const gone = trailerVersion(dir);

    // Assert
    expect(gone).not.toBe(before);
    expect(gone).not.toBe(reads);
  });

  it("builds the app with the version of the files in public/trailer", () => {
    // Act
    const built = config.env?.OSIRUS_TRAILER_VERSION;

    // Assert
    expect(built).toBe(trailerVersion());
  });

  it("lets browsers keep only this build's trailer URLs for a year", async () => {
    // Act
    const rules = (await config.headers?.()) ?? [];
    const trailer = rules.filter((rule) => rule.source.startsWith("/trailer"));

    // Assert
    expect(trailer).toEqual([
      {
        source: "/trailer/:file*",
        has: [{ type: "query", key: "v", value: trailerVersion() }],
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
    ]);
  });
});
