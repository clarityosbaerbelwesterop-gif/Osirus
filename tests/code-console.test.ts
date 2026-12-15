import { describe, expect, it } from "vitest";
import {
  consoleSteps,
  nextTodo,
  shortDuration,
  STEP_KIND_LABEL,
  stepKind,
  thinkingVerb,
  THINKING_VERBS,
  todoStates,
} from "../src/lib/ui/code-console";

// The live console of a Code run: every step gets its kind and its time,
// the task list shows what is done and what comes next.

describe("a step's kind", () => {
  it("reads the activity line the way a person would", () => {
    expect(stepKind("src/median.ts gelesen")).toBe("read");
    expect(stepKind("Fehlenden Test für gerade Längen geschrieben")).toBe(
      "write",
    );
    expect(stepKind("Tests ausgeführt: 42 grün")).toBe("test");
    expect(stepKind("npm install ausgeführt")).toBe("run");
    expect(stepKind("Repository-Struktur erkundet")).toBe("search");
    expect(stepKind("Branch fix/median gepusht")).toBe("git");
    expect(stepKind("Pull Request geöffnet")).toBe("git");
    expect(stepKind("Arbeitsumgebung bereit: osirus-demo/stats-lib")).toBe(
      "setup",
    );
    expect(stepKind("Etwas Unbekanntes")).toBe("step");
  });
});

describe("console rows", () => {
  it("time every finished step until the next one began", () => {
    const rows = consoleSteps([
      { id: "a", label: "src/a.ts gelesen", at: "2026-11-30T10:00:00Z" },
      { id: "b", label: "src/a.ts geändert", at: "2026-11-30T10:00:12Z" },
      { id: "c", label: "Tests ausgeführt", at: "2026-11-30T10:01:17Z" },
    ]);
    expect(rows.map((row) => [row.kind, row.durationMs])).toEqual([
      ["read", 12_000],
      ["write", 65_000],
      ["test", null],
    ]);
    expect(shortDuration(12_000)).toBe("12 s");
    expect(shortDuration(65_000)).toBe("1:05 Min.");
  });
});

describe("a person's message during the run", () => {
  it("stands in the console as theirs, whatever its words", () => {
    // Act
    const rows = consoleSteps([
      { id: "a", label: "src/a.ts gelesen", at: "2026-11-30T10:00:00Z" },
      {
        id: "b",
        label: "Tests bitte zuerst ausführen",
        at: "2026-11-30T10:00:05Z",
        note: true,
      },
    ]);

    // Assert
    expect(rows.map((row) => row.kind)).toEqual(["read", "note"]);
    expect(STEP_KIND_LABEL[rows[1]!.kind]).toBe("Du");
  });
});

describe("the task list", () => {
  const todos = [
    { text: "Code lesen", done: true },
    { text: "Test schreiben", done: false },
    { text: "Tests ausführen", done: false },
    { text: "Pull Request öffnen", done: false },
  ];

  it("marks what is done, the task in progress and what is open", () => {
    expect(todoStates(todos).map((todo) => todo.state)).toEqual([
      "done",
      "current",
      "open",
      "open",
    ]);
  });

  it("names the task after the one in progress", () => {
    expect(nextTodo(todos)).toBe("Tests ausführen");
    expect(nextTodo([{ text: "Letzter", done: false }])).toBeNull();
    expect(nextTodo([])).toBeNull();
  });
});

describe("while the model thinks", () => {
  it("shows a changing verb, the same one at the same moment", () => {
    expect(THINKING_VERBS).toContain(thinkingVerb(0));
    expect(thinkingVerb(1_000)).toBe(thinkingVerb(2_000));
    expect(thinkingVerb(0)).not.toBe(thinkingVerb(3_000));
  });
});
