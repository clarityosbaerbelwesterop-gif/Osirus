import { describe, expect, it } from "vitest";
import {
  ownText,
  runObjective,
  titleFromGoal,
} from "../src/lib/cloud-agents/goal";
import { cloudAgentAllowance } from "../src/lib/cloud-agents/limits";
import {
  firstSentences,
  namedFiles,
  outcomeText,
  type EndedRun,
} from "../src/lib/cloud-agents/outcome";
import {
  cloudAgentStatus,
  cloudAgentView,
  isOver,
} from "../src/lib/cloud-agents/types";

// The words and numbers of cloud agents that need no database.

const metered = (plan: string | null, freeOnly = false) =>
  cloudAgentAllowance({ freeOnly, quota: { plan } });

describe("how many cloud agents work at once", () => {
  it.each([
    ["pro", 3],
    ["developer", 5],
    ["ultra_100", 10],
    ["ultra_200", 20],
  ])("is fixed for the plan %s", (plan, atOnce) => {
    expect(metered(plan)).toEqual({ plan, atOnce, demo: false });
  });

  it("is one on the free plan, as a demo", () => {
    expect(metered("free", true)).toEqual({
      plan: "free",
      atOnce: 1,
      demo: true,
    });
  });

  it("has a default for a plan it does not know, prototype names included", () => {
    expect(metered("enterprise").atOnce).toBe(5);
    expect(metered("constructor").atOnce).toBe(5);
  });

  it("counts per seat in a team: every member has agents of their own", () => {
    expect(metered("team").atOnce).toBe(4);
    expect(metered("business").atOnce).toBe(6);
  });

  it("is limited for owners too, who have no plan", () => {
    expect(cloudAgentAllowance({ freeOnly: false, quota: null })).toEqual({
      plan: null,
      atOnce: 20,
      demo: false,
    });
  });
});

describe("the status of a cloud agent", () => {
  it.each([
    [{ runStatus: null, starting: true }, "starting"],
    [{ runStatus: "queued" }, "starting"],
    [{ runStatus: "running" }, "working"],
    [{ runStatus: "verifying" }, "working"],
    [{ runStatus: "waiting_for_approval" }, "waiting"],
    [{ runStatus: "waiting_for_approval", decided: true }, "working"],
    [{ runStatus: "running", paused: true }, "paused"],
    [{ runStatus: "cancelling" }, "stopping"],
    [{ runStatus: "completed" }, "done"],
    [{ runStatus: "failed" }, "failed"],
    [{ runStatus: "cancelled" }, "stopped"],
  ] as const)("reads %o as %s", (input, status) => {
    expect(cloudAgentStatus(input)).toBe(status);
  });

  it("calls a start that never became a run failed", () => {
    expect(cloudAgentStatus({ runStatus: null, starting: false })).toBe(
      "failed",
    );
  });

  it("shows a further start before the run that ended earlier", () => {
    expect(cloudAgentStatus({ runStatus: "completed", starting: true })).toBe(
      "starting",
    );
  });

  it("is over only once nothing happens any more", () => {
    expect(isOver("done")).toBe(true);
    expect(isOver("stopped")).toBe(true);
    expect(isOver("stopping")).toBe(false);
    expect(isOver("waiting")).toBe(false);
  });

  it("opens an unknown filter as all agents", () => {
    expect(cloudAgentView("archive")).toBe("archive");
    expect(cloudAgentView("everything")).toBe("all");
  });
});

describe("the title of a cloud agent", () => {
  it("is the goal's first line, without marks around it", () => {
    expect(titleFromGoal("\n## Preise vergleichen.\n\nDrei Anbieter.")).toBe(
      "Preise vergleichen",
    );
  });

  it("is cut at a word when the line is long", () => {
    const title = titleFromGoal(
      "Vergleiche die Preise der zehn größten Anbieter für Solarmodule in Süddeutschland und schreibe einen Bericht",
    );

    expect(title.length).toBeLessThanOrEqual(81);
    expect(title.endsWith("…")).toBe(true);
    expect(title).not.toMatch(/\s…$/);
  });

  it("exists for a goal without words", () => {
    expect(titleFromGoal("---\n???")).toBe("Cloud Agent");
  });
});

describe("what the run is given", () => {
  const code = {
    kind: "code",
    repository: "https://github.com/acme/shop",
    branch: "main",
  } as const;

  it("names the repository and the branch, and the person's text comes back out", () => {
    const objective = runObjective("Behebe den Fehler.\nMit Test.", code);

    expect(objective).toBe(
      "Behebe den Fehler.\nMit Test.\nhttps://github.com/acme/shop\nmain",
    );
    expect(ownText(objective, code)).toBe("Behebe den Fehler.\nMit Test.");
  });

  it("names the demo project in words", () => {
    const demo = { kind: "code", repository: "osirus:demo", branch: "main" };

    const objective = runObjective("Behebe den Fehler.", demo as typeof code);

    expect(objective).toContain("Demo-Projekt (ohne GitHub)");
    expect(objective).not.toContain("osirus:demo");
    expect(ownText(objective, demo as typeof code)).toBe("Behebe den Fehler.");
  });

  it("repeats a public repository the first goal named in a later message", () => {
    const task = {
      kind: "task",
      repository: "https://github.com/acme/data",
      branch: null,
    } as const;

    const objective = runObjective("Und jetzt als Tabelle.", task);

    expect(objective).toBe(
      "Und jetzt als Tabelle.\nhttps://github.com/acme/data",
    );
    expect(ownText(objective, task)).toBe("Und jetzt als Tabelle.");
  });

  it("is the text alone for a computer without a repository", () => {
    const place = { kind: "task", repository: null, branch: null } as const;

    expect(runObjective("Rechne das aus.", place)).toBe("Rechne das aus.");
    expect(ownText("Rechne das\naus.", place)).toBe("Rechne das\naus.");
  });
});

describe("what a cloud agent's end is told with", () => {
  const ended: EndedRun = {
    status: "completed",
    answers: [],
    failure: null,
    abandoned: null,
    pullRequest: null,
    files: 0,
  };

  it("takes the first sentences of the answer as plain words", () => {
    const text = firstSentences(
      "## Ergebnis\n\n**Drei Anbieter** sind günstiger als [deiner](https://example.test). Der beste ist Nummer zwei. Mehr steht unten.\n\n```ts\nconst a = 1;\n```",
    );

    expect(text).toBe(
      "Drei Anbieter sind günstiger als deiner. Der beste ist Nummer zwei.",
    );
  });

  it("does not split a sentence at an abbreviation followed by a small word", () => {
    expect(
      firstSentences("Das kostet ca. drei Euro z.B. im Netz. Fertig."),
    ).toBe("Das kostet ca. drei Euro z.B. im Netz. Fertig.");
  });

  it("cuts one very long sentence at a word", () => {
    const text = firstSentences(`${"sehr ".repeat(100)}lang.`)!;

    expect(text.length).toBeLessThanOrEqual(280);
    expect(text.endsWith("sehr…")).toBe(true);
  });

  it("leaves the run's own report out and names what is ready", () => {
    const text = outcomeText({
      ...ended,
      answers: [
        "Der Fehler in der Kasse ist behoben.",
        "### Abschlussbericht\n\n**Geändert:** 2 Dateien",
      ],
      pullRequest: "https://github.com/acme/shop/pull/7",
      files: 2,
    });

    expect(text).toBe(
      "Der Fehler in der Kasse ist behoben. Der Pull Request liegt bereit.",
    );
  });

  it("counts the files when there is no pull request", () => {
    expect(
      outcomeText({ ...ended, answers: ["Der Bericht steht."], files: 1 }),
    ).toBe("Der Bericht steht. 1 Datei liegt bereit.");
    expect(outcomeText({ ...ended, files: 3 })).toBe(
      "3 Dateien liegen bereit.",
    );
  });

  it("says something for an end without any text", () => {
    expect(outcomeText(ended)).toBe("Die Aufgabe ist erledigt.");
    expect(outcomeText({ ...ended, status: "failed" })).toMatch(
      /noch einmal starten/,
    );
  });

  it("gives the reason of a run that failed or was given up", () => {
    expect(
      outcomeText({ ...ended, status: "failed", failure: "Kein Zugriff." }),
    ).toBe("Kein Zugriff.");
    expect(
      outcomeText({
        ...ended,
        status: "cancelled",
        abandoned: "Die Freigabe ist abgelaufen.",
      }),
    ).toBe("Die Freigabe ist abgelaufen.");
  });
});

describe("the files an answer names", () => {
  it.each([
    ["Die Datei quadrate.csv ist fertig.", ["quadrate.csv"]],
    [
      "Siehe `daten/preise 1.csv` und Übersicht.xlsx.",
      ["1.csv", "Übersicht.xlsx"],
    ],
    ["Bericht.md, dann noch einmal Bericht.md", ["Bericht.md"]],
    ["Quelle: https://example.com/a/bericht.pdf", []],
    ["Schreib an ada@firma.md oder lies www.firma.de/x.html", []],
    ["Version 2.5 kostet 3.50 Euro, z.B. im Mai.", []],
  ])("in %j are %j", (answer, files) => {
    expect(namedFiles(answer)).toEqual(files);
  });
});
