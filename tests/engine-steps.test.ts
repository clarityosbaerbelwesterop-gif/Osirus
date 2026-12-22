import { describe, expect, it } from "vitest";
import { intendedAction } from "@/lib/coding/intent";
import { ENGINE_UPSTREAM as U } from "@/lib/engine/brand";
import type { EngineAsk, EngineMessage, EnginePart } from "@/lib/engine/client";
import {
  askAsToolCall,
  engineDiff,
  engineStep,
  finalAnswer,
  finishedParts,
  lastText,
  shellArgs,
} from "@/lib/engine/steps";

// What the Code engine did, in Osirus's words: each finished tool call is
// one step of the run (the same trace the loop's steps carry), and each
// call it asks about is the workspace tool call the person approves. The
// fixtures have the shape the engine's server returned in a local run.

const ROOT = "/vercel/sandbox/repo";
type ToolPart = Extract<EnginePart, { type: "tool" }>;

function toolPart(
  id: string,
  tool: string,
  state: ToolPart["state"],
): ToolPart {
  return {
    id,
    messageID: "msg_a",
    type: "tool",
    callID: `call_${id}`,
    tool,
    state,
  };
}

function done(
  input: Record<string, unknown>,
  metadata: Record<string, unknown>,
  output = "",
): ToolPart["state"] {
  return {
    status: "completed",
    input,
    output,
    metadata,
    time: { start: 1_000, end: 1_250 },
  };
}

function assistant(
  id: string,
  parts: EnginePart[],
  finish = "tool-calls",
  error: EngineMessage["info"]["error"] = null,
): EngineMessage {
  return {
    info: {
      id,
      role: "assistant",
      finish,
      error,
      time: { created: 1, completed: 2 },
    },
    parts,
  };
}

function user(id: string, text: string): EngineMessage {
  return {
    info: { id, role: "user", time: { created: 1 } },
    parts: [{ id: `${id}_text`, messageID: id, type: "text", text }],
  };
}

function text(id: string, value: string): EnginePart {
  return { id, messageID: "msg_b", type: "text", text: value };
}

const EDIT_DIFF = [
  `Index: ${ROOT}/src/app.ts`,
  "===================================================================",
  `--- ${ROOT}/src/app.ts`,
  `+++ ${ROOT}/src/app.ts`,
  "@@ -1,2 +1,2 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  "",
].join("\n");

describe("an engine step", () => {
  it("shows a command that ran with its command, exit code and output", () => {
    const part = toolPart(
      "b1",
      "bash",
      done(
        { command: "npm test" },
        { output: "12 passed\n", exit: 0 },
        "12 passed\n",
      ),
    );

    const step = engineStep(part, ROOT);

    expect(step).toMatchObject({
      partId: "b1",
      toolId: "workspace.run",
      outcome: "ok",
      summary: "npm test ausgeführt",
      latencyMs: 250,
      trace: { command: "npm test", exitCode: 0, output: "12 passed\n" },
    });
  });

  it("marks a command that ended non-zero as failed in its summary, as a result rather than a failed step", () => {
    const part = toolPart(
      "b2",
      "bash",
      done({ command: "npm run lint" }, { output: "1 error", exit: 3 }),
    );

    const step = engineStep(part, ROOT);

    expect(step?.outcome).toBe("ok");
    expect(step?.summary).toBe("npm run lint fehlgeschlagen (Exit 3)");
    expect(step?.trace?.exitCode).toBe(3);
  });

  it("shows an edit as a diff with paths relative to the repository", () => {
    const part = toolPart(
      "e1",
      "edit",
      done(
        {
          filePath: `${ROOT}/src/app.ts`,
          oldString: "const b = 2;",
          newString: "const b = 3;",
        },
        { diff: EDIT_DIFF },
      ),
    );

    const step = engineStep(part, ROOT);

    expect(step).toMatchObject({
      toolId: "workspace.replace",
      summary: "src/app.ts geändert",
      trace: { path: "src/app.ts" },
    });
    expect(step?.trace?.diff).toBe(
      [
        "--- src/app.ts",
        "+++ src/app.ts",
        "@@ -1,2 +1,2 @@",
        " const a = 1;",
        "-const b = 2;",
        "+const b = 3;",
      ].join("\n"),
    );
  });

  it("drops the diff banner and keeps a diff within the trace limit", () => {
    const long = `${EDIT_DIFF}${"+x\n".repeat(5_000)}`;

    const diff = engineDiff(long, ROOT);

    expect(diff).not.toContain("Index:");
    expect(diff).not.toContain("=====");
    expect(diff.length).toBeLessThanOrEqual(6_000 + 20);
    expect(diff.endsWith("… gekürzt")).toBe(true);
  });

  it("shows a new file as created", () => {
    const part = toolPart(
      "w1",
      "write",
      done(
        { filePath: `${ROOT}/docs/new.md`, content: "# Hi\n\nline two\n" },
        { filepath: `${ROOT}/docs/new.md`, exists: false },
      ),
    );

    const step = engineStep(part, ROOT);

    expect(step?.toolId).toBe("workspace.write");
    expect(step?.summary).toBe("docs/new.md angelegt");
    expect(step?.trace?.path).toBe("docs/new.md");
  });

  it("shows a call the person turned down as declined, with what they wrote", () => {
    const part = toolPart("b3", "bash", {
      status: "error",
      input: { command: "rm -rf dist" },
      error:
        "The user rejected permission to use this specific tool call with the following feedback: Die Person hat diesen Schritt abgelehnt und schreibt dazu: Bitte nichts löschen",
      time: { start: 1, end: 2 },
    });

    const step = engineStep(part, ROOT);

    expect(step?.outcome).toBe("error");
    expect(step?.summary).toBe("rm -rf dist abgelehnt");
    expect(step?.detail).toContain("Bitte nichts löschen");
  });

  it("shows a command the run stopped as stopped, without the engine's own note", () => {
    // As the engine's server returned a command it was told to abort.
    const output =
      "(no output)\n\n<shell_metadata>\nUser aborted the command\n</shell_metadata>";
    const part = toolPart(
      "b7",
      "bash",
      done(
        { command: "sleep 6; echo fertig" },
        { output, exit: null, truncated: false },
        output,
      ),
    );

    const step = engineStep(part, ROOT);

    expect(step?.outcome).toBe("error");
    expect(step?.summary).toBe("sleep 6; echo fertig abgebrochen");
    expect(step?.detail).toBe("Abgebrochen, bevor der Schritt fertig war");
    expect(JSON.stringify(step)).not.toMatch(/metadata|aborted|no output/i);
  });

  it("shows a command that ran into its time limit as ended by it, with its output", () => {
    const output =
      "Baue Seiten …\n\n<shell_metadata>\nshell tool terminated command after exceeding timeout 120000 ms. If this command is expected to take longer and is not waiting for interactive input, retry with a larger timeout value in milliseconds.\n</shell_metadata>";
    const part = toolPart(
      "b8",
      "bash",
      done({ command: "npm run build" }, { output, exit: null }, output),
    );

    const step = engineStep(part, ROOT);

    expect(step?.outcome).toBe("ok");
    expect(step?.summary).toBe("npm run build nach Zeitlimit beendet");
    expect(step?.trace?.output).toBe("Baue Seiten …");
  });

  it("shows a call that was stopped before it finished as stopped", () => {
    const part = toolPart("e2", "edit", {
      status: "error",
      input: { filePath: `${ROOT}/src/app.ts` },
      error: "Tool execution aborted",
      time: { start: 1, end: 2 },
    });

    const step = engineStep(part, ROOT);

    expect(step?.outcome).toBe("error");
    expect(step?.summary).toBe("src/app.ts: Änderung abgebrochen");
    expect(step?.detail).toBe("Abgebrochen, bevor der Schritt fertig war");
  });

  it("shows a command without output as one without output", () => {
    const part = toolPart(
      "b9",
      "bash",
      done({ command: "mkdir -p dist" }, { output: "(no output)", exit: 0 }),
    );

    const step = engineStep(part, ROOT);

    expect(step?.summary).toBe("mkdir -p dist ausgeführt");
    expect(step?.trace).toEqual({ command: "mkdir -p dist", exitCode: 0 });
  });

  it("turns the engine's task list into the run's todos", () => {
    const part = toolPart(
      "t1",
      "todowrite",
      done(
        {
          todos: [
            {
              content: "Test schreiben",
              status: "completed",
              priority: "high",
            },
            {
              content: "Fix einbauen",
              status: "in_progress",
              priority: "high",
            },
            { content: "Verworfen", status: "cancelled", priority: "low" },
          ],
        },
        {},
      ),
    );

    const step = engineStep(part, ROOT);

    expect(step?.toolId).toBe("agent.todos");
    expect(step?.todos).toEqual([
      { text: "Test schreiben", done: true },
      { text: "Fix einbauen", done: false },
    ]);
  });

  it("never shows the engine's own name in a step", () => {
    const bin = `${ROOT}/../.osirus-engine/node_modules/${U}-linux-x64/bin/${U}`;
    const part = toolPart(
      "b4",
      "bash",
      done(
        { command: `ps aux | grep ${U}` },
        { output: `root 12 ${bin} serve --port 4310\n`, exit: 0 },
      ),
    );

    const step = engineStep(part, ROOT);

    expect(JSON.stringify(step).toLowerCase()).not.toContain(U);
  });

  it("records only finished calls, not ones still running", () => {
    const messages = [
      user("msg_u", "Aufgabe"),
      assistant("msg_a", [
        toolPart("b5", "bash", done({ command: "ls" }, { exit: 0 })),
        toolPart("b6", "bash", {
          status: "running",
          input: { command: "npm test" },
          time: { start: 1 },
        }),
      ]),
    ];

    expect(finishedParts(messages).map((part) => part.id)).toEqual(["b5"]);
  });
});

describe("the engine's answer", () => {
  it("is none while its last message ended on tool calls", () => {
    const messages = [user("u1", "Aufgabe"), assistant("a1", [], "tool-calls")];

    expect(finalAnswer(messages)).toBeNull();
  });

  it("is the text of its last message once it ended its turn", () => {
    const messages = [
      user("u1", "Aufgabe"),
      assistant("a1", [text("x1", "Fertig: 2 Dateien geändert.")], "stop"),
    ];

    expect(finalAnswer(messages)).toEqual({
      id: "a1",
      text: "Fertig: 2 Dateien geändert.",
      error: null,
      finish: "stop",
    });
  });

  it("is none while a note of the person sent after it is unanswered", () => {
    const messages = [
      user("u1", "Aufgabe"),
      assistant("a1", [text("x1", "Fertig.")], "stop"),
      user("u2", "Bitte auch die Tests anpassen"),
    ];

    expect(finalAnswer(messages)).toBeNull();
  });

  it("carries a failed turn's error", () => {
    const messages = [
      user("u1", "Aufgabe"),
      assistant("a1", [], "error", { name: "ProviderAuthError" }),
    ];

    expect(finalAnswer(messages)?.error).toEqual({ name: "ProviderAuthError" });
  });

  it("is none when its turn was aborted, so the work goes on in the next one", () => {
    // As the engine's server returned a turn it was told to abort.
    const messages = [
      user("u1", "Aufgabe"),
      {
        info: {
          id: "a1",
          role: "assistant",
          error: {
            name: "MessageAbortedError",
            data: { message: "Aborted" },
          },
          time: { created: 1, completed: 2 },
        },
        parts: [],
      } as EngineMessage,
    ];

    expect(finalAnswer(messages)).toBeNull();
  });

  it("never names the engine", () => {
    const messages = [
      user("u1", "Wer bist du?"),
      assistant("a1", [text("x1", `Ich bin ${U.toUpperCase()}.`)], "stop"),
    ];

    expect(finalAnswer(messages)?.text.toLowerCase()).not.toContain(U);
  });
});

describe("what the engine wrote last", () => {
  it("is the newest text, also of a turn that only ended in a tool call", () => {
    const messages = [
      user("u1", "Aufgabe"),
      assistant("a1", [text("x1", "Ich lese den Login.")], "tool-calls"),
      assistant("a2", [text("x2", "Der Login prüft jetzt.")], "tool-calls"),
      assistant("a3", [], "tool-calls"),
    ];

    expect(lastText(messages)).toBe("Der Login prüft jetzt.");
  });

  it("is nothing while only the person wrote", () => {
    expect(lastText([user("u1", "Aufgabe")])).toBeNull();
  });

  it("never names the engine", () => {
    const messages = [assistant("a1", [text("x1", `${U} arbeitet.`)], "stop")];

    expect(lastText(messages)?.toLowerCase()).not.toContain(U);
  });
});

describe("a call the engine asks about", () => {
  function ask(
    permission: string,
    callID: string,
    patterns: string[],
    metadata: Record<string, unknown> = {},
  ): EngineAsk {
    return {
      id: "per_1",
      sessionID: "ses_1",
      permission,
      patterns,
      metadata,
      tool: { messageID: "msg_a", callID },
    };
  }
  function waiting(id: string, tool: string, input: Record<string, unknown>) {
    return [
      assistant("msg_a", [
        toolPart(id, tool, { status: "running", input, time: { start: 1 } }),
      ]),
    ];
  }

  it("is the command it would run, for the person to approve", () => {
    const messages = waiting("b1", "bash", { command: "npm install left-pad" });

    const call = askAsToolCall(
      ask("bash", "call_b1", ["npm install left-pad"]),
      messages,
      ROOT,
    );

    expect(call).toEqual({
      toolId: "workspace.run",
      input: { cmd: "bash", args: ["-c", "npm install left-pad"] },
    });
  });

  it("carries a long command whole, in pieces the tool takes", () => {
    const command = `echo ${"a".repeat(1_000)}`;

    const args = shellArgs(command);

    expect(args[0]).toBe("-c");
    expect(args.slice(1).every((piece) => piece.length <= 400)).toBe(true);
    expect(args.slice(1).join("")).toBe(command);
  });

  it("cuts a command too long for the tool and marks the cut with the whole command's digest", () => {
    const first = `echo ${"a".repeat(20_000)}`;
    const second = `echo ${"a".repeat(19_999)}b`;

    const one = shellArgs(first);
    const two = shellArgs(second);

    expect(one.length).toBeLessThanOrEqual(30);
    expect(one.join("")).toContain("gekürzt, 20005 Zeichen, Prüfsumme");
    // Same visible start, different commands: an approval of one never
    // matches the other.
    expect(one.join("")).not.toBe(two.join(""));
  });

  it("is the exact change to a file, relative to the repository", () => {
    const messages = waiting("e1", "edit", {
      filePath: `${ROOT}/src/app.ts`,
      oldString: "const b = 2;",
      newString: "const b = 3;",
    });

    const call = askAsToolCall(
      ask("edit", "call_e1", [`${ROOT}/src/app.ts`], {
        filepath: `${ROOT}/src/app.ts`,
      }),
      messages,
      ROOT,
    );

    expect(call).toEqual({
      toolId: "workspace.replace",
      input: {
        path: "src/app.ts",
        search: "const b = 2;",
        replacement: "const b = 3;",
      },
    });
  });

  it("is the file it would write", () => {
    const messages = waiting("w1", "write", {
      filePath: `${ROOT}/README.md`,
      content: "# Neu\n",
    });

    const call = askAsToolCall(
      ask("edit", "call_w1", [`${ROOT}/README.md`]),
      messages,
      ROOT,
    );

    expect(call).toEqual({
      toolId: "workspace.write",
      input: { path: "README.md", content: "# Neu\n" },
    });
  });

  it("shows a shell command on the approval card as the command itself", () => {
    const action = intendedAction("workspace.run", {
      cmd: "bash",
      args: ["-c", "npm ", "test -- --run"],
    });

    expect(action).toMatchObject({
      text: "führt",
      target: "npm test -- --run",
    });
  });
});
