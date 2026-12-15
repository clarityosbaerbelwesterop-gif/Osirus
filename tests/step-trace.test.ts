import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  replacementDiff,
  stepTrace,
  TRACE_LIMITS,
  writtenDiff,
} from "../src/lib/agent/step-trace";
import type { ToolResult } from "../src/lib/tools/registry";
import { diffLines, readTrace } from "../src/lib/ui/step-trace-view";
import { TraceBody, TracedStep } from "../src/components/run-status/step-trace";

const ok = (toolId: string, data: unknown): ToolResult => ({
  toolId,
  ok: true,
  untrusted: true,
  data,
  latencyMs: 5,
});

describe("a step's trace", () => {
  it("keeps a command, its exit code and the end of its output, without colour codes or keys", () => {
    // Arrange
    const printed = [
      ...Array.from({ length: 900 }, (_, index) => `line ${index}`),
      "\u001b[31mFAIL\u001b[0m median.test.ts",
      "token=ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    ].join("\n");

    // Act
    const trace = stepTrace(
      "workspace.run",
      { commandId: "test" },
      ok("workspace.run", {
        command: "npm test",
        exitCode: 1,
        stdout: printed,
        stderr: "1 failed",
      }),
    );

    // Assert
    expect(trace?.command).toBe("npm test");
    expect(trace?.exitCode).toBe(1);
    expect(trace?.output?.length).toBeLessThanOrEqual(TRACE_LIMITS.output + 2);
    expect(trace?.output?.startsWith("…\n")).toBe(true);
    expect(trace?.output).toContain("FAIL median.test.ts");
    expect(trace?.output).not.toContain("\u001b");
    expect(trace?.output).not.toContain("ghp_");
    expect(trace?.output?.endsWith("1 failed")).toBe(true);
  });

  it("turns an exact edit into a diff at its line, with the lines both sides share as context", () => {
    // Arrange, Act
    const diff = replacementDiff(
      "const a = 1;\nreturn sorted[mid];\n}",
      "const a = 1;\nreturn (sorted[mid - 1] + sorted[mid]) / 2;\n}",
      12,
    );

    // Assert
    expect(diff.split("\n")).toEqual([
      "@@ -12,3 +12,3 @@",
      " const a = 1;",
      "-return sorted[mid];",
      "+return (sorted[mid - 1] + sorted[mid]) / 2;",
      " }",
    ]);
  });

  it("shows a written file's first lines as added and says how many more there are", () => {
    // Arrange
    const content = Array.from({ length: 100 }, (_, i) => `row ${i}`).join(
      "\n",
    );

    // Act
    const lines = writtenDiff(`${content}\n`).split("\n");

    // Assert
    expect(lines[0]).toBe("@@ -0,0 +1,100 @@");
    expect(lines.filter((line) => line.startsWith("+"))).toHaveLength(
      TRACE_LIMITS.lines,
    );
    expect(lines.at(-1)).toBe(" … 20 weitere Zeilen");
  });

  it("gives an edit and a write their file, and nothing to a failed call or a read", () => {
    // Arrange, Act
    const edit = stepTrace(
      "workspace.replace",
      { path: "src/median.ts", search: "a", replacement: "b" },
      ok("workspace.replace", { path: "src/median.ts", line: 3 }),
    );
    const write = stepTrace(
      "workspace.write",
      { path: "tests/median.test.ts", content: "it()\n" },
      ok("workspace.write", { path: "tests/median.test.ts", bytes: 5 }),
    );
    const failed = stepTrace(
      "workspace.run",
      { commandId: "test" },
      {
        toolId: "workspace.run",
        ok: false,
        untrusted: true,
        error: "unknown_command:x",
        latencyMs: 1,
      },
    );
    const read = stepTrace(
      "workspace.read",
      { path: "src/median.ts" },
      ok("workspace.read", { path: "src/median.ts", content: "x" }),
    );

    // Assert
    expect(edit).toEqual({
      path: "src/median.ts",
      diff: "@@ -3,1 +3,1 @@\n-a\n+b",
    });
    expect(write?.path).toBe("tests/median.test.ts");
    expect(write?.diff).toBe("@@ -0,0 +1,1 @@\n+it()");
    expect(failed).toBeUndefined();
    expect(read).toBeUndefined();
  });

  it("cuts a very large change and says so", () => {
    // Arrange
    const huge = Array.from({ length: 70 }, () => "x".repeat(150)).join("\n");

    // Act
    const diff = replacementDiff("old", huge, 1);

    // Assert
    expect(diff.length).toBeLessThanOrEqual(TRACE_LIMITS.diff + 12);
    expect(diff.endsWith(" … gekürzt")).toBe(true);
  });
});

describe("a trace in the run views", () => {
  it("keeps only fields that are what they claim", () => {
    // Arrange, Act
    const read = readTrace({
      command: "npm test",
      exitCode: "0",
      output: 42,
      diff: "+a",
      extra: "<script>",
    });

    // Assert
    expect(read).toEqual({ command: "npm test", diff: "+a" });
    expect(readTrace(null)).toBeNull();
    expect(readTrace({ exitCode: 1.5 })).toBeNull();
  });

  it("reads a git patch's headers apart from its added and removed lines", () => {
    // Arrange, Act
    const lines = diffLines(
      "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n same",
    );

    // Assert
    expect(lines.map((line) => line.kind)).toEqual([
      "file",
      "file",
      "file",
      "hunk",
      "remove",
      "add",
      "context",
    ]);
  });

  it("shows a command with its exit, its output and a diff in colour-coded lines", () => {
    // Arrange, Act
    const html = renderToStaticMarkup(
      createElement(TraceBody, {
        trace: {
          command: "npm test",
          exitCode: 1,
          output: "1 failed",
          diff: "@@ -1,1 +1,1 @@\n-a\n+b",
        },
      }),
    );

    // Assert
    expect(html).toContain("npm test");
    expect(html).toContain("Exit 1");
    expect(html).not.toContain("data-ok");
    expect(html).toContain('aria-label="Ausgabe"');
    expect(html).toContain(
      '<span class="trace-line" data-kind="remove">-a</span>',
    );
    expect(html).toContain(
      '<span class="trace-line" data-kind="add">+b</span>',
    );
  });

  it("offers a traced step as a line that opens, named by the line itself", () => {
    // Arrange, Act
    const html = renderToStaticMarkup(
      createElement(
        TracedStep,
        { runId: "run-1", eventId: "e1" },
        createElement("span", null, "Tests ausgeführt"),
      ),
    );

    // Assert
    expect(html).toMatch(
      /^<details class="step-trace"><summary class="step-trace-summary"><span>Tests ausgeführt<\/span><span class="sr-only"> – Details<\/span>/,
    );
    expect(html).toContain("Lädt …");
  });
});
