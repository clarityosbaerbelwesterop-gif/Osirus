import { describe, expect, it } from "vitest";
import {
  isRunReport,
  openPoints,
  runReport,
  type RunFacts,
} from "../src/lib/coding/run-report";
import type { SelfCheck } from "../src/lib/coding/self-check";
import type { CheckRun } from "../src/lib/coding/session";

// The last message of an autonomous Code run. It is built from what the run
// recorded, so it must not claim more than that: a check that did not run is
// not green, and a cut-off run is not done.

const check = (phase: string, exitCode: number | null) =>
  ({ phase, command: `npm run ${phase}`, exitCode }) as CheckRun;
const selfCheck = (more: Partial<SelfCheck>): SelfCheck => ({
  status: "passed",
  repairs: 0,
  files: "f",
  job: "j",
  runs: [],
  ...more,
});
const facts = (more: Partial<RunFacts>): RunFacts => ({
  outcome: "completed",
  files: ["src/a.ts"],
  checks: [],
  selfCheck: null,
  delivery: null,
  deliveryProblem: null,
  unfinished: false,
  delivers: true,
  ...more,
});

describe("the report of a Code run", () => {
  it("is not written when the run only answered", () => {
    expect(runReport(facts({ files: [] }))).toBeNull();
  });

  it("names the first files and counts the rest", () => {
    const files = Array.from({ length: 11 }, (_, index) => `src/${index}.ts`);

    const report = runReport(facts({ files }))!;

    expect(report).toContain("11 Dateien: `src/0.ts`");
    expect(report).toContain("`src/7.ts` und 3 weitere");
    expect(report).not.toContain("src/8.ts");
  });

  it("says that work nobody checked was not checked", () => {
    expect(runReport(facts({}))).toContain("**Geprüft:** Nicht geprüft.");
    expect(
      runReport(facts({ selfCheck: selfCheck({ status: "no_checks" }) })),
    ).toContain("Das Repository hat keine Prüfungen hinterlegt.");
  });

  it("lists green and red checks apart, and the red ones as open", () => {
    const report = runReport(
      facts({ checks: [check("lint", 0), check("test", 1)] }),
    )!;

    expect(report).toContain("**Geprüft:** bestanden: Lint (`npm run lint`)");
    expect(report).toContain("nicht bestanden: Tests (`npm run test`)");
    expect(report).toContain("**Offen:** Tests nicht bestanden");
  });

  it("does not call a check that could not run a failure of the work", () => {
    const [point] = openPoints({
      selfCheck: selfCheck({ status: "blocked", runs: [check("test", 1)] }),
      unfinished: false,
    });

    expect(point).toContain("Tests ließ sich hier nicht prüfen");
  });

  it("counts only repairs that were checked", () => {
    const runs = [check("test", 1)];
    const point = (more: Partial<SelfCheck>) =>
      openPoints({
        selfCheck: selfCheck({ runs, ...more }),
        unfinished: false,
      });

    expect(point({ status: "failed", repairs: 1 })[0]).toContain(
      "auch nach 1 Reparatur nicht bestanden",
    );
    // The third was asked for when the run ended.
    expect(point({ status: "open", repairs: 3 })[0]).toContain(
      "auch nach 2 Reparaturen nicht bestanden",
    );
    expect(point({ status: "open", repairs: 1 })[0]).toBe(
      "Tests nicht bestanden (`npm run test`).",
    );
  });

  it("says that a run which hit its limit is not done", () => {
    expect(runReport(facts({ unfinished: true }))).toContain(
      "**Offen:** Die Aufgabe ist nicht ganz fertig",
    );
  });

  it.each([
    [
      "github_write_grant_missing: connect GitHub",
      "nicht mit Schreibrecht verbunden",
    ],
    [
      "pull_request_failed:403:Resource not accessible",
      "GitHub hat das Öffnen abgelehnt",
    ],
    [
      "push_failed:remote: Permission to acme/shop denied",
      "GitHub hat den neuen Branch abgelehnt",
    ],
  ])(
    "puts the reason for a missing pull request in plain words: %s",
    (reason, words) => {
      const report = runReport(facts({ deliveryProblem: reason }))!;

      expect(report).toContain(words);
      expect(report).not.toContain(reason);
    },
  );

  it("can be told from the agent's own answer", () => {
    expect(isRunReport(runReport(facts({}))!)).toBe(true);
    expect(isRunReport("Fertig.")).toBe(false);
  });
});
