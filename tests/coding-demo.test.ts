import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DEMO_FILES, DEMO_REPOSITORY } from "../src/lib/coding/demo-project";
import {
  codingDemoFromRunInput,
  codingGrantFromRunInput,
} from "../src/lib/product/coding-grant";

// The demo project for Code (customer review 2026-12-01): a new account
// tries Code without GitHub. Its task must stay real: one test fails as
// shipped, and the one-line fix makes them all pass.

const dir = mkdtempSync(path.join(tmpdir(), "osirus-demo-"));
for (const file of DEMO_FILES) {
  mkdirSync(path.dirname(path.join(dir, file.path)), { recursive: true });
  writeFileSync(path.join(dir, file.path), file.content);
}

afterAll(() => rmSync(dir, { recursive: true, force: true }));

function runTests() {
  // TAP explicitly: Node 24 (CI) defaults to the spec reporter ("ℹ pass 3"),
  // Node 22 to TAP ("# pass 3") when the output is not a terminal.
  const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap"], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, NODE_OPTIONS: "" },
  });
  return { code: run.status, out: `${run.stdout}${run.stderr}` };
}

describe("the demo project", () => {
  it("ships with exactly one failing test: tax on the amount before the discount", () => {
    const run = runTests();
    expect(run.code).not.toBe(0);
    expect(run.out).toMatch(/# pass 3/);
    expect(run.out).toMatch(/# fail 1/);
    expect(run.out).toContain(
      "Mit Rabatt wird die Steuer auf den rabattierten Betrag berechnet",
    );
  });

  it("passes every test once the tax is taken after the discount", () => {
    const file = path.join(dir, "rechnung.js");
    const source = readFileSync(file, "utf8");
    expect(source).toContain("Math.round((summe * steuersatz) / 100)");
    writeFileSync(
      file,
      source.replace(
        "Math.round((summe * steuersatz) / 100)",
        "Math.round((nachRabatt * steuersatz) / 100)",
      ),
    );
    const run = runTests();
    expect(run.code).toBe(0);
    expect(run.out).toMatch(/# pass 4/);
  });

  it("is a Code run of its own, never a GitHub grant", () => {
    const input = {
      surface: "coding",
      coding: { repository: DEMO_REPOSITORY, branch: "main", effort: "mittel" },
    };
    expect(codingDemoFromRunInput(input)).toMatchObject({
      repository: DEMO_REPOSITORY,
      branch: "main",
      effort: "mittel",
    });
    // No token or GitHub tool is ever reached for it.
    expect(codingGrantFromRunInput(input)).toBeNull();
    expect(codingDemoFromRunInput({ ...input, surface: "ai" })).toBeNull();
    expect(
      codingDemoFromRunInput({
        surface: "coding",
        coding: {
          repository: "https://github.com/a/b",
          branch: "main",
          effort: "mittel",
        },
      }),
    ).toBeNull();
  });
});
