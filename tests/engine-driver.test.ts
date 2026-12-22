import { describe, expect, it } from "vitest";
import {
  EngineSessionMissing,
  EngineUnavailable,
  type EngineAsk,
  type EngineClient,
  type EngineMessage,
  type EnginePart,
} from "@/lib/engine/client";
import { engineRules, type EngineAction } from "@/lib/engine/config";
import {
  CONTINUE_TEXT,
  GRANT_REFRESH_MS,
  RESUME_TEXT,
  RULES_TEXT,
  STALL_MS,
  STALLED_TEXT,
  TIME_OVER_TEXT,
  WRAP_UP_MS,
  WRAP_UP_TEXT,
  driveEngine,
  newEngineState,
  noteText,
  type EngineDriverDeps,
  type EngineState,
} from "@/lib/engine/driver";
import type { EngineStep } from "@/lib/engine/steps";

// One Code run on the engine, slice by slice, against a scripted engine:
// it starts the engine and sends the task, records each finished call as a
// step, answers the calls it asks about from Osirus's approvals (waiting
// for a person across slices), forwards the person's notes, follows the
// permission switch, recovers a restarted engine or a lost session, hands
// the slice back at its deadline, and delivers the finished work.

const ROOT = "/vercel/sandbox/repo";
const TASK = "Aufgabe:\nBehebe den Fehler im Login.";
const START = 1_000_000;

type ToolPart = Extract<EnginePart, { type: "tool" }>;

function bash(id: string, command: string, status: "running" | "completed") {
  const state: ToolPart["state"] =
    status === "running"
      ? { status, input: { command }, time: { start: 1 } }
      : {
          status,
          input: { command },
          output: "ok\n",
          metadata: { output: "ok\n", exit: 0 },
          time: { start: 1, end: 2 },
        };
  return {
    id,
    messageID: "msg_a",
    type: "tool",
    callID: `call_${id}`,
    tool: "bash",
    state,
  } satisfies ToolPart;
}

function edit(id: string): ToolPart {
  return {
    id,
    messageID: "msg_a",
    type: "tool",
    callID: `call_${id}`,
    tool: "edit",
    state: {
      status: "completed",
      input: {
        filePath: `${ROOT}/src/login.ts`,
        oldString: "a",
        newString: "b",
      },
      output: "Edit applied successfully.",
      metadata: { diff: "@@ -1 +1 @@\n-a\n+b\n" },
      time: { start: 1, end: 2 },
    },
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
    parts: [{ id: `${id}_t`, messageID: id, type: "text", text }],
  };
}

function answered(text: string, parts: EnginePart[] = []): EngineMessage[] {
  return [
    user("u1", TASK),
    assistant("a1", parts),
    assistant(
      "a2",
      [{ id: "x1", messageID: "a2", type: "text", text }],
      "stop",
    ),
  ];
}

function askFor(id: string, callID: string, command: string): EngineAsk {
  return {
    id,
    sessionID: "ses_1",
    permission: "bash",
    patterns: [command],
    metadata: { command },
    tool: { messageID: "msg_a", callID },
  };
}

/** An engine that does what each test scripts, and remembers what it was told. */
function fakeEngine() {
  const engine = {
    sessions: 0,
    busy: false,
    asks: [] as EngineAsk[],
    messages: [] as EngineMessage[],
    /** status() calls that fail as if the engine were down. */
    down: 0,
    /** The session is gone (its data was lost). */
    missing: false,
    prompts: [] as Array<{ session: string; text: string }>,
    replies: [] as Array<{ id: string; reply: string; message?: string }>,
    rules: [] as Array<{ session: string; permission: unknown }>,
    created: [] as Array<{ title: string; permission: unknown }>,
    aborted: [] as string[],
    /** status() calls an aborted turn still shows as busy. */
    winding: 0,
    /** Whether the session was busy when each prompt came. */
    promptBusy: [] as boolean[],
    /** Sessions the engine opened itself, for helpers, with their messages. */
    helpers: {} as Record<string, EngineMessage[]>,
    /** What the engine does when a prompt comes (scripted per test). */
    onPrompt: undefined as undefined | ((text: string) => void),
    client: undefined as unknown as EngineClient,
  };
  engine.client = {
    health: async () => ({ healthy: true, version: "test" }),
    createSession: async (body) => {
      engine.created.push(body);
      engine.sessions += 1;
      engine.missing = false;
      return { id: `ses_${engine.sessions}` };
    },
    updatePermission: async (session, permission) => {
      if (engine.missing) throw new EngineSessionMissing();
      engine.rules.push({ session, permission });
    },
    prompt: async (session, body) => {
      if (engine.missing) throw new EngineSessionMissing();
      engine.prompts.push({ session, text: body.text });
      engine.promptBusy.push(engine.busy);
      engine.onPrompt?.(body.text);
    },
    status: async () => {
      if (engine.down > 0) {
        engine.down -= 1;
        throw new EngineUnavailable("http_502");
      }
      if (engine.winding > 0) {
        engine.winding -= 1;
        if (engine.winding === 0) engine.busy = false;
      }
      return engine.busy
        ? Object.fromEntries(
            [`ses_${engine.sessions}`, ...Object.keys(engine.helpers)].map(
              (id) => [id, { type: "busy" as const }],
            ),
          )
        : {};
    },
    asks: async () => engine.asks,
    reply: async (id, reply, message) => {
      engine.replies.push({ id, reply, message });
      engine.asks = engine.asks.filter((ask) => ask.id !== id);
    },
    messages: async (session) => {
      if (engine.missing) throw new EngineSessionMissing();
      return engine.helpers[session] ?? engine.messages;
    },
    abort: async (session) => {
      engine.aborted.push(session);
      // The turn ends a moment later, and the calls it asked about with it.
      if (engine.busy) engine.winding = 2;
      engine.asks = engine.asks.filter((ask) => ask.sessionID !== session);
    },
  };
  return engine;
}

type Engine = ReturnType<typeof fakeEngine>;

/** The driver's dependencies on a fake clock; `script` runs one entry per poll. */
function harness(
  engine: Engine,
  options: {
    started?: boolean;
    script?: Array<() => void>;
    deps?: Partial<EngineDriverDeps>;
  } = {},
) {
  let clock = START;
  let polls = 0;
  const steps: EngineStep[] = [];
  const starts: boolean[] = [];
  const deps: EngineDriverDeps = {
    start: async ({ restart }) => {
      starts.push(restart);
      return {
        client: engine.client,
        root: ROOT,
        started: restart || (options.started ?? true),
      };
    },
    decide: async () => "ask",
    approve: async () => "approved",
    notes: async () => [],
    step: async (step) => {
      steps.push(step);
    },
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      options.script?.[polls]?.();
      polls += 1;
    },
    ...options.deps,
  };
  return {
    deps,
    steps,
    starts,
    advance: (ms: number) => {
      clock += ms;
    },
    now: () => clock,
  };
}

function drive(
  run: ReturnType<typeof harness>,
  state: EngineState | undefined,
  options: {
    seconds?: number;
    signal?: AbortSignal;
    isYield?: boolean;
    /** When the run's working time ends (epoch ms of the fake clock). */
    workUntil?: number;
  } = {},
) {
  return driveEngine({
    state,
    title: "Behebe den Fehler im Login.",
    task: TASK,
    deadline: run.now() + (options.seconds ?? 30) * 1000,
    workUntil: options.workUntil,
    signal: options.signal ?? new AbortController().signal,
    isYield: () => options.isYield ?? true,
    deps: run.deps,
  });
}

describe("a Code run on the engine", () => {
  it("starts the engine, sends the task once and records each finished call once", async () => {
    const engine = fakeEngine();
    engine.busy = true;
    engine.messages = [
      user("u1", TASK),
      assistant("a1", [bash("b1", "npm test", "completed")]),
    ];
    const run = harness(engine, {
      script: [
        () => undefined,
        () => {
          engine.busy = false;
          engine.messages = answered("Fehler behoben.", [
            bash("b1", "npm test", "completed"),
          ]);
        },
      ],
    });

    const { outcome, state } = await drive(run, undefined);

    expect(outcome).toEqual({ kind: "complete", answer: "Fehler behoben." });
    expect(engine.created).toHaveLength(1);
    expect(engine.prompts).toEqual([{ session: "ses_1", text: TASK }]);
    expect(run.steps.map((step) => step.partId)).toEqual(["b1"]);
    expect(state.steps).toBe(1);
  });

  it("gives the session the rules of the person's permission", async () => {
    const engine = fakeEngine();
    engine.messages = answered("Fertig.");
    const run = harness(engine, {
      deps: {
        decide: async (toolId) =>
          toolId === "workspace.replace" ? "allow" : "ask",
      },
    });

    await drive(run, undefined);

    expect(engine.created[0]?.permission).toEqual(
      expect.arrayContaining([
        { permission: "edit", pattern: "*", action: "allow" },
        { permission: "bash", pattern: "*", action: "ask" },
        { permission: "websearch", pattern: "*", action: "deny" },
      ]),
    );
  });

  it("answers a call the engine asks about once Osirus approves it", async () => {
    const engine = fakeEngine();
    engine.busy = true;
    engine.messages = [
      user("u1", TASK),
      assistant("a1", [bash("b1", "npm ci", "running")]),
    ];
    engine.asks = [askFor("per_1", "call_b1", "npm ci")];
    const asked: Array<{ toolId: string; input: Record<string, unknown> }> = [];
    const run = harness(engine, {
      deps: {
        approve: async (call) => {
          asked.push(call);
          return "approved";
        },
      },
    });

    await drive(run, undefined, { seconds: 3 });

    expect(asked).toEqual([
      {
        toolId: "workspace.run",
        input: { cmd: "bash", args: ["-c", "npm ci"] },
      },
    ]);
    expect(engine.replies).toEqual([
      { id: "per_1", reply: "once", message: undefined },
    ]);
  });

  it("parks while a person decides, then answers the same call on resume", async () => {
    const engine = fakeEngine();
    engine.busy = true;
    engine.messages = [
      user("u1", TASK),
      assistant("a1", [bash("b1", "npm ci", "running")]),
    ];
    engine.asks = [askFor("per_1", "call_b1", "npm ci")];
    let decision: "pending" | "approved" = "pending";
    const first = harness(engine, {
      deps: { approve: async () => decision },
    });

    const parked = await drive(first, undefined);

    expect(parked.outcome).toEqual({ kind: "waiting" });
    expect(parked.state.pending).toEqual({
      askId: "per_1",
      toolId: "workspace.run",
      input: { cmd: "bash", args: ["-c", "npm ci"] },
    });
    expect(engine.replies).toEqual([]);

    decision = "approved";
    const second = harness(engine, {
      started: false,
      deps: { approve: async () => decision },
      script: [
        () => {
          engine.busy = false;
          engine.messages = answered("Abhängigkeiten installiert.");
        },
      ],
    });
    const resumed = await drive(second, parked.state);

    expect(engine.replies).toEqual([
      { id: "per_1", reply: "once", message: undefined },
    ]);
    expect(resumed.outcome).toEqual({
      kind: "complete",
      answer: "Abhängigkeiten installiert.",
    });
    expect(resumed.state.pending).toBeUndefined();
    // The task was sent once, in the first slice.
    expect(engine.prompts).toEqual([{ session: "ses_1", text: TASK }]);
  });

  it("tells the engine what the person wrote when they turned a call down", async () => {
    const engine = fakeEngine();
    engine.busy = true;
    engine.messages = [
      user("u1", TASK),
      assistant("a1", [bash("b1", "npm i", "running")]),
    ];
    engine.asks = [askFor("per_1", "call_b1", "npm i")];
    const run = harness(engine, {
      deps: { approve: async () => ({ rejected: "Nimm lieber pnpm" }) },
    });

    await drive(run, undefined, { seconds: 2 });

    expect(engine.replies).toHaveLength(1);
    expect(engine.replies[0]).toMatchObject({ id: "per_1", reply: "reject" });
    expect(engine.replies[0]?.message).toContain("Nimm lieber pnpm");
  });

  it("refuses a call the workspace does not allow, so the engine finds another way", async () => {
    const engine = fakeEngine();
    engine.busy = true;
    engine.messages = [
      user("u1", TASK),
      assistant("a1", [bash("b1", "curl x", "running")]),
    ];
    engine.asks = [askFor("per_1", "call_b1", "curl x")];
    const run = harness(engine, {
      deps: { approve: async () => ({ denied: "policy_denied" }) },
    });

    await drive(run, undefined, { seconds: 2 });

    expect(engine.replies[0]).toMatchObject({ reply: "reject" });
    expect(engine.replies[0]?.message).toContain("nicht erlaubt");
  });

  it("forwards each note of the person once while it works", async () => {
    const engine = fakeEngine();
    engine.busy = true;
    engine.messages = [user("u1", TASK)];
    const run = harness(engine, {
      deps: {
        notes: async (after) =>
          [{ sequence: 5, text: "Bitte auch Tests schreiben" }].filter(
            (note) => note.sequence > after,
          ),
      },
    });

    const { state } = await drive(run, undefined, { seconds: 12 });

    expect(engine.prompts).toEqual([
      { session: "ses_1", text: TASK },
      { session: "ses_1", text: noteText("Bitte auch Tests schreiben") },
    ]);
    expect(state.notesSeen).toBe(5);
  });

  it("follows a looser permission while it works, without ending the turn", async () => {
    const engine = fakeEngine();
    engine.busy = true;
    engine.messages = [user("u1", TASK)];
    let bashAction: EngineAction = "ask";
    const run = harness(engine, {
      deps: {
        decide: async (toolId) =>
          toolId === "workspace.run" ? bashAction : "allow",
      },
      script: [
        () => {
          bashAction = "allow";
        },
      ],
    });

    await drive(run, undefined, { seconds: 20 });

    expect(engine.rules).toHaveLength(1);
    expect(engine.rules[0]?.permission).toEqual(
      expect.arrayContaining([
        { permission: "bash", pattern: "*", action: "allow" },
      ]),
    );
    expect(engine.aborted).toEqual([]);
    expect(engine.prompts).toEqual([{ session: "ses_1", text: TASK }]);
  });

  it("ends the running turn when the permission gets stricter, and goes on under the new rules", async () => {
    const engine = fakeEngine();
    engine.busy = true;
    engine.messages = [user("u1", TASK)];
    let bashAction: EngineAction = "allow";
    const run = harness(engine, {
      deps: {
        decide: async (toolId) =>
          toolId === "workspace.run" ? bashAction : "allow",
      },
      script: [
        () => {
          bashAction = "ask";
        },
      ],
    });

    await drive(run, undefined, { seconds: 20 });

    // The engine holds a turn's rules until the turn ends.
    expect(engine.aborted).toEqual(["ses_1"]);
    expect(engine.rules.at(-1)?.permission).toEqual(
      expect.arrayContaining([
        { permission: "bash", pattern: "*", action: "ask" },
      ]),
    );
    expect(engine.prompts.map((prompt) => prompt.text)).toEqual([
      TASK,
      RULES_TEXT,
    ]);
    // Only once the aborted turn has ended: a prompt right after an abort
    // hangs the engine.
    expect(engine.promptBusy.at(-1)).toBe(false);
  });

  it("waits on the call asked again when a stricter permission ended the turn it waited in", async () => {
    const engine = fakeEngine();
    engine.sessions = 1;
    engine.busy = true;
    engine.messages = [
      user("u1", TASK),
      assistant("a1", [bash("b1", "npm ci", "running")]),
    ];
    engine.asks = [askFor("per_1", "call_b1", "npm ci")];
    engine.onPrompt = (text) => {
      if (text !== RULES_TEXT) return;
      // The turn under the new rules asks for the same call again.
      engine.busy = true;
      engine.asks = [askFor("per_2", "call_b2", "npm ci")];
    };
    const state: EngineState = {
      ...newEngineState(),
      sessionId: "ses_1",
      rulesKey: JSON.stringify(engineRules({ edit: "allow", bash: "ask" })),
      pending: {
        askId: "per_1",
        toolId: "workspace.run",
        input: { cmd: "bash", args: ["-c", "npm ci"] },
      },
    };
    const run = harness(engine, {
      started: false,
      deps: { decide: async () => "ask", approve: async () => "pending" },
    });

    const { outcome, state: after } = await drive(run, state);

    expect(engine.aborted).toEqual(["ses_1"]);
    expect(engine.prompts.map((prompt) => prompt.text)).toEqual([RULES_TEXT]);
    expect(outcome).toEqual({ kind: "waiting" });
    expect(after.pending?.askId).toBe("per_2");
  });

  it("hands the slice back at its deadline and resumes without sending the task again", async () => {
    const engine = fakeEngine();
    engine.busy = true;
    engine.messages = [user("u1", TASK)];
    const first = harness(engine);

    const slice = await drive(first, undefined, { seconds: 5 });

    expect(slice.outcome).toEqual({ kind: "progress" });
    const second = harness(engine, {
      started: false,
      script: [
        () => {
          engine.busy = false;
          engine.messages = answered("Fertig.");
        },
      ],
    });
    const resumed = await drive(second, slice.state);

    expect(resumed.outcome).toEqual({ kind: "complete", answer: "Fertig." });
    expect(engine.created).toHaveLength(1);
    expect(engine.prompts).toEqual([{ session: "ses_1", text: TASK }]);
  });

  it("restarts an engine that stopped answering and tells it to continue", async () => {
    const engine = fakeEngine();
    engine.messages = answered("Fertig.");
    engine.down = 3;
    const run = harness(engine);

    const { outcome, state } = await drive(run, undefined);

    expect(run.starts).toEqual([false, true]);
    expect(engine.prompts.map((prompt) => prompt.text)).toEqual([
      TASK,
      CONTINUE_TEXT,
    ]);
    expect(state.restarts).toBe(1);
    expect(outcome).toEqual({ kind: "complete", answer: "Fertig." });
  });

  it("opens a lost session again with the task and a note that part may be done", async () => {
    const engine = fakeEngine();
    engine.busy = true;
    engine.messages = [user("u1", TASK)];
    const run = harness(engine, {
      script: [
        () => {
          engine.missing = true;
        },
      ],
    });

    const { state } = await drive(run, undefined, { seconds: 4 });

    expect(engine.created).toHaveLength(2);
    expect(engine.prompts.at(-1)).toEqual({
      session: "ses_2",
      text: `${TASK}\n\n${RESUME_TEXT}`,
    });
    expect(state.sessionId).toBe("ses_2");
    expect(state.restarts).toBe(1);
  });

  it("opens a new session when the one it resumes is gone", async () => {
    const engine = fakeEngine();
    engine.missing = true;
    engine.messages = answered("Fertig.");
    const state: EngineState = { ...newEngineState(), sessionId: "ses_old" };
    const run = harness(engine, { started: false });

    const { outcome } = await drive(run, state);

    expect(engine.prompts[0]).toEqual({
      session: "ses_1",
      text: `${TASK}\n\n${RESUME_TEXT}`,
    });
    expect(outcome).toEqual({ kind: "complete", answer: "Fertig." });
  });

  it("prompts an idle engine that never answered twice, then hands the run to the loop", async () => {
    const engine = fakeEngine();
    engine.messages = [user("u1", TASK)];
    const run = harness(engine);

    const { outcome } = await drive(run, undefined, { seconds: 300 });

    expect(outcome).toEqual({ kind: "unavailable", reason: "engine_idle" });
    expect(engine.prompts.map((prompt) => prompt.text)).toEqual([
      TASK,
      TASK,
      TASK,
    ]);
  });

  it("delivers the finished work and adds the pull request to the answer", async () => {
    const engine = fakeEngine();
    engine.messages = answered("Login repariert.", [edit("e1")]);
    const delivered: Array<{ answer: string; edits: number }> = [];
    const run = harness(engine, {
      deps: {
        deliver: async (answer, edits) => {
          delivered.push({ answer, edits });
          return { delivered: "https://github.com/acme/app/pull/7" };
        },
      },
    });

    const { outcome } = await drive(run, undefined);

    expect(delivered).toEqual([{ answer: "Login repariert.", edits: 1 }]);
    expect(outcome).toEqual({
      kind: "complete",
      answer:
        "Login repariert.\n\nPull Request: https://github.com/acme/app/pull/7",
    });
  });

  it("waits for the delivery's approval and completes without the engine on resume", async () => {
    const engine = fakeEngine();
    engine.messages = answered("Login repariert.", [edit("e1")]);
    let result: "waiting" | { delivered: string | null } = "waiting";
    const first = harness(engine, {
      deps: { deliver: async () => result },
    });

    const parked = await drive(first, undefined);

    expect(parked.outcome).toEqual({ kind: "waiting" });
    expect(parked.state.phase).toBe("deliver");
    result = { delivered: null };
    const second = harness(engine, { deps: { deliver: async () => result } });
    const resumed = await drive(second, parked.state);

    expect(resumed.outcome).toEqual({
      kind: "complete",
      answer: "Login repariert.",
    });
    expect(second.starts).toEqual([]);
  });

  it("says in the answer when the pull request could not be opened", async () => {
    const engine = fakeEngine();
    engine.messages = answered("Login repariert.", [edit("e1")]);
    const run = harness(engine, {
      deps: {
        deliver: async () => ({ failed: "Die Freigabe wurde abgelehnt." }),
      },
    });

    const { outcome } = await drive(run, undefined);

    expect(outcome).toEqual({
      kind: "complete",
      answer:
        "Login repariert.\n\nDer Pull Request konnte nicht geöffnet werden: Die Freigabe wurde abgelehnt.",
    });
  });

  it("stops the engine's turn when the run is cancelled", async () => {
    const engine = fakeEngine();
    engine.busy = true;
    engine.messages = [user("u1", TASK)];
    const controller = new AbortController();
    const run = harness(engine, {
      script: [() => controller.abort(new Error("cancelled"))],
    });

    const { outcome } = await drive(run, undefined, {
      signal: controller.signal,
      isYield: false,
    });

    expect(outcome).toEqual({ kind: "aborted" });
    expect(engine.aborted).toEqual(["ses_1"]);
  });

  it("hands a turn the engine could not finish to the loop", async () => {
    const engine = fakeEngine();
    engine.messages = [
      user("u1", TASK),
      assistant("a1", [], "error", { name: "ProviderAuthError" }),
    ];
    const run = harness(engine);

    const { outcome } = await drive(run, undefined);

    expect(outcome).toEqual({
      kind: "unavailable",
      reason: "engine_turn_failed: ProviderAuthError",
    });
  });

  it("hands the run to the loop when the engine cannot start", async () => {
    const engine = fakeEngine();
    const run = harness(engine, {
      deps: {
        start: async () => {
          throw new EngineUnavailable("install_failed_1");
        },
      },
    });

    const { outcome } = await drive(run, undefined);

    expect(outcome).toEqual({
      kind: "unavailable",
      reason: "engine_unavailable: install_failed_1",
    });
    expect(engine.created).toEqual([]);
  });

  it("restarts the engine with a fresh grant before the old one ends", async () => {
    const engine = fakeEngine();
    engine.busy = true;
    engine.messages = [user("u1", TASK)];
    const state: EngineState = {
      ...newEngineState(),
      sessionId: "ses_1",
      grantAt: START - GRANT_REFRESH_MS - 1,
    };
    engine.sessions = 1;
    const run = harness(engine, { started: false });

    const { state: after } = await drive(run, state, { seconds: 2 });

    expect(run.starts).toEqual([true]);
    expect(after.grantAt).toBe(START);
    expect(engine.prompts).toEqual([{ session: "ses_1", text: CONTINUE_TEXT }]);
  });
});

describe("when the run's working time ends", () => {
  const says = (id: string, text: string): EnginePart => ({
    id,
    messageID: "a1",
    type: "text",
    text,
  });
  /** An engine in the middle of its work: one edit done, one command running. */
  function working() {
    const engine = fakeEngine();
    engine.busy = true;
    engine.messages = [
      user("u1", TASK),
      assistant("a1", [says("t1", "Der Login prüft jetzt den Token.")]),
      assistant("a2", [edit("e1"), bash("b1", "npm test", "running")]),
    ];
    return engine;
  }

  it("tells the engine once, some minutes before, to bring its work to an end", async () => {
    const engine = working();
    const run = harness(engine);
    const workUntil = START + WRAP_UP_MS + 3_000;

    const first = await drive(run, undefined, { seconds: 10, workUntil });
    const second = await drive(run, first.state, { seconds: 10, workUntil });

    expect(second.outcome).toEqual({ kind: "progress" });
    expect(engine.prompts.map((prompt) => prompt.text)).toEqual([
      TASK,
      WRAP_UP_TEXT,
      // The fake says "started" on every attach: a new process goes on.
      CONTINUE_TEXT,
    ]);
    expect(engine.aborted).toEqual([]);
  });

  it("ends the turn, keeps its last words and delivers what is there", async () => {
    const engine = working();
    const delivered: string[] = [];
    const run = harness(engine, {
      deps: {
        deliver: async (answer) => {
          delivered.push(answer);
          return { delivered: "https://github.com/acme/app/pull/8" };
        },
      },
    });

    const { outcome, state } = await drive(run, undefined, {
      seconds: 200,
      workUntil: START + 5_000,
    });

    const answer = `${TIME_OVER_TEXT} Das ist der letzte Stand:\n\nDer Login prüft jetzt den Token.`;
    expect(engine.aborted).toEqual(["ses_1"]);
    expect(delivered).toEqual([answer]);
    expect(outcome).toEqual({
      kind: "complete",
      answer: `${answer}\n\nPull Request: https://github.com/acme/app/pull/8`,
    });
    expect(run.steps.map((step) => step.partId)).toEqual(["e1"]);
    expect(state.phase).toBe("deliver");
  });

  it("leaves the closing to the next slice when this one has too little time for it", async () => {
    const engine = working();
    const first = harness(engine);
    const workUntil = START + 5_000;
    const slice = await drive(first, undefined, { seconds: 30, workUntil });
    const prompts = engine.prompts.length;
    const second = harness(engine, { started: false });
    second.advance(60_000);

    const closed = await drive(second, slice.state, {
      seconds: 200,
      workUntil,
    });

    expect(slice.outcome).toEqual({ kind: "progress" });
    expect(first.now()).toBe(START + 30_000);
    expect(closed.outcome).toMatchObject({ kind: "complete" });
    expect(engine.aborted).toEqual(["ses_1"]);
    // Nothing new is asked of an engine whose time is over.
    expect(engine.prompts).toHaveLength(prompts);
  });

  it("waits out a slice too short to close in instead of handing it back at once", async () => {
    const engine = working();
    engine.sessions = 1;
    const state: EngineState = { ...newEngineState(), sessionId: "ses_1" };
    const run = harness(engine, { started: false });

    const { outcome } = await drive(run, state, {
      seconds: 20,
      workUntil: START - 1,
    });

    expect(outcome).toEqual({ kind: "progress" });
    expect(run.now()).toBe(START + 20_000);
    expect(engine.aborted).toEqual([]);
  });

  it("delivers the files without an engine that no longer answers", async () => {
    const engine = working();
    const state: EngineState = {
      ...newEngineState(),
      sessionId: "ses_1",
      edits: 2,
    };
    const asked: boolean[] = [];
    const delivered: Array<{ answer: string; edits: number }> = [];
    const run = harness(engine, {
      deps: {
        start: async ({ attachOnly }) => {
          asked.push(attachOnly ?? false);
          throw new EngineUnavailable("not_running");
        },
        deliver: async (answer, edits) => {
          delivered.push({ answer, edits });
          return { delivered: null };
        },
      },
    });

    const { outcome } = await drive(run, state, {
      seconds: 200,
      workUntil: START - 1,
    });

    expect(asked).toEqual([true]);
    expect(delivered).toEqual([{ answer: TIME_OVER_TEXT, edits: 2 }]);
    expect(outcome).toEqual({ kind: "complete", answer: TIME_OVER_TEXT });
  });

  it("gives the answer of an engine that finished between two slices as it is", async () => {
    const engine = fakeEngine();
    engine.sessions = 1;
    engine.messages = answered("Fehler behoben.");
    const state: EngineState = { ...newEngineState(), sessionId: "ses_1" };
    const run = harness(engine, { started: false });

    const { outcome } = await drive(run, state, {
      seconds: 200,
      workUntil: START - 1,
    });

    expect(outcome).toEqual({ kind: "complete", answer: "Fehler behoben." });
    expect(engine.aborted).toEqual([]);
  });

  it("tells a session opened again in the last minutes that they are the last", async () => {
    const engine = working();
    engine.missing = true;
    engine.sessions = 1;
    const state: EngineState = {
      ...newEngineState(),
      sessionId: "ses_1",
      wrapUp: true,
    };
    const run = harness(engine, { started: false });

    await drive(run, state, { seconds: 5, workUntil: START + 60_000 });

    expect(engine.prompts).toEqual([
      { session: "ses_2", text: `${TASK}\n\n${RESUME_TEXT}` },
      { session: "ses_2", text: WRAP_UP_TEXT },
    ]);
  });
});

describe("the check of an engine's finished work", () => {
  const RED = "Nicht bestanden: Tests. Behebe die Ursache.";

  /** An engine that starts on a prompt a moment after it took it. */
  function slowToStart(engine: Engine, reply: () => EngineMessage[]) {
    let countdown = -1;
    engine.onPrompt = (text) => {
      if (text === RED) countdown = 3;
    };
    return () => {
      if (countdown > 0) countdown -= 1;
      else if (countdown === 0) {
        engine.messages = reply();
        countdown = -1;
      }
    };
  }

  it("comes before the delivery", async () => {
    const engine = fakeEngine();
    engine.messages = answered("Fertig.");
    const order: string[] = [];
    const run = harness(engine, {
      deps: {
        check: async () => {
          order.push("check");
          return null;
        },
        deliver: async () => {
          order.push("deliver");
          return { delivered: "https://github.com/acme/shop/pull/1" };
        },
      },
    });

    const { outcome } = await drive(run, undefined);

    expect(order).toEqual(["check", "deliver"]);
    expect(outcome).toEqual({
      kind: "complete",
      answer: "Fertig.\n\nPull Request: https://github.com/acme/shop/pull/1",
    });
  });

  it("sends what is red back once and waits for a new answer, not the old one", async () => {
    // Arrange: for a few looks after the repair was sent, the engine is
    // still idle and its last message is the answer that was just checked.
    const engine = fakeEngine();
    engine.messages = answered("Fertig.");
    const tick = slowToStart(engine, () => [
      ...answered("Fertig."),
      user("u2", RED),
      assistant(
        "a3",
        [{ id: "x3", messageID: "a3", type: "text", text: "Repariert." }],
        "stop",
      ),
    ]);
    const checks: number[] = [];
    const run = harness(engine, {
      script: Array.from({ length: 10 }, () => tick),
      deps: {
        check: async () => {
          checks.push(checks.length + 1);
          return checks.length === 1 ? RED : null;
        },
      },
    });

    // Act
    const { outcome } = await drive(run, undefined);

    // Assert
    expect(outcome).toEqual({ kind: "complete", answer: "Repariert." });
    expect(checks).toEqual([1, 2]);
    expect(engine.prompts.map((prompt) => prompt.text)).toEqual([TASK, RED]);
  });

  it("sends the repair again when the engine never took it up", async () => {
    const engine = fakeEngine();
    engine.messages = answered("Fertig.");
    const run = harness(engine, { deps: { check: async () => RED } });

    await drive(run, undefined, { seconds: 600 });

    const texts = engine.prompts.map((prompt) => prompt.text);
    expect(texts.slice(0, 3)).toEqual([TASK, RED, RED]);
    expect(texts).not.toContain(CONTINUE_TEXT);
  });

  it("goes on in the next slice when this one ends in the middle of it", async () => {
    // Arrange: the slice's time is up while the checks run.
    const engine = fakeEngine();
    engine.messages = answered("Fertig.");
    const slice = new AbortController();
    const first = harness(engine, {
      deps: {
        check: async () => {
          slice.abort(new Error("background_budget"));
          throw new Error("background_budget");
        },
      },
    });

    // Act
    const { outcome: cut, state } = await drive(first, undefined, {
      signal: slice.signal,
    });
    const second = harness(engine, {
      started: false,
      deps: { check: async () => null },
    });
    const { outcome } = await drive(second, structuredClone(state));

    // Assert: the engine is not needed for it, nor told to go on.
    expect(cut).toEqual({ kind: "progress" });
    expect(state.phase).toBe("check");
    expect(outcome).toEqual({ kind: "complete", answer: "Fertig." });
    expect(second.starts).toEqual([]);
    expect(engine.prompts.map((prompt) => prompt.text)).toEqual([TASK]);
  });

  it("gives a repair asked for at the end of a slice to the engine in the next", async () => {
    const engine = fakeEngine();
    engine.messages = answered("Fertig.");
    const state = {
      ...newEngineState(),
      sessionId: "ses_1",
      phase: "check" as const,
      answer: "Fertig.",
      finishedBy: "a2",
    };
    engine.sessions = 1;
    const run = harness(engine, {
      started: true,
      deps: { check: async () => RED },
    });

    const { state: after } = await drive(run, state, { seconds: 2 });

    // A restarted process: the repair is what it goes on with.
    expect(engine.prompts.map((prompt) => prompt.text)).toEqual([RED]);
    expect(after.repair).toMatchObject({ told: true, after: "a2" });
  });

  it("tells a delivery whether the work was cut off by the run's time", async () => {
    const engine = fakeEngine();
    engine.busy = true;
    engine.messages = [
      user("u1", TASK),
      assistant("a1", [bash("b1", "npm test", "completed")]),
    ];
    const seen: boolean[] = [];
    const run = harness(engine, {
      deps: {
        check: async () => {
          throw new Error("no time for checks");
        },
        deliver: async (_answer, _edits, unfinished) => {
          seen.push(unfinished);
          return "skipped";
        },
      },
    });

    await drive(run, undefined, { workUntil: START + 5_000, seconds: 120 });

    expect(seen).toEqual([true]);
  });
});

describe("an engine that hangs", () => {
  const MINUTE = 60_000;
  /** At work on a command that shows nothing. */
  function hanging(command = "npm run dev", timeout?: number) {
    const engine = fakeEngine();
    engine.busy = true;
    const part = bash("b1", command, "running");
    if (timeout) part.state.input = { command, timeout };
    engine.messages = [user("u1", TASK), assistant("a1", [part])];
    return engine;
  }

  it("is stopped after twelve minutes without anything new, told why, and goes on", async () => {
    // Arrange: a server in the foreground; told of it, the engine finishes.
    const engine = hanging();
    engine.onPrompt = (text) => {
      if (text !== STALLED_TEXT) return;
      engine.busy = false;
      engine.messages = answered("Läuft jetzt im Hintergrund.");
    };
    const lines: string[] = [];
    const run = harness(engine, {
      deps: {
        tell: async (line) => {
          lines.push(line);
        },
      },
    });

    // Act
    const { outcome } = await drive(run, undefined, { seconds: 3_600 });

    // Assert
    expect(outcome).toEqual({
      kind: "complete",
      answer: "Läuft jetzt im Hintergrund.",
    });
    expect(engine.aborted).toEqual(["ses_1"]);
    expect(engine.promptBusy.at(-1)).toBe(false);
    expect(lines).toEqual([
      "Ein Schritt kam nicht voran, Code versucht es anders",
    ]);
    const after = run.now() - START;
    expect(after).toBeGreaterThanOrEqual(STALL_MS);
    expect(after).toBeLessThan(STALL_MS + 2 * MINUTE);
  });

  it("gives the run to the loop when it hangs again and got nowhere since", async () => {
    const engine = hanging();
    engine.onPrompt = () => {
      engine.busy = true;
    };
    const run = harness(engine);

    const { outcome } = await drive(run, undefined, { seconds: 3_600 });

    expect(outcome).toEqual({ kind: "unavailable", reason: "engine_stalled" });
    expect(run.now() - START).toBeLessThan(2 * STALL_MS + 3 * MINUTE);
  });

  it("is counted across slices, but not while nobody watched", async () => {
    // Arrange: slices of four minutes with an hour's pause after the second.
    const engine = hanging();
    const run = harness(engine, { started: false });
    let state: EngineState | undefined;
    const slice = async () => {
      const done = await drive(run, structuredClone(state), { seconds: 240 });
      state = done.state;
    };

    // Act
    await slice();
    await slice();
    run.advance(60 * MINUTE);
    await slice();
    const early = [...engine.aborted];
    await slice();
    await slice();

    // Assert
    expect(early).toEqual([]);
    expect(engine.aborted).toEqual(["ses_1"]);
  });

  it("is not taken for hanging while its command prints or its helper works", async () => {
    // Arrange: every five minutes something new, here or at the helper.
    const engine = hanging("npm test");
    engine.helpers = { ses_help: [user("h1", "Suche die Stelle")] };
    let polls = 0;
    const run = harness(engine, {
      deps: {
        notes: async () => {
          polls += 1;
          const round = Math.floor(polls / 100);
          const part = engine.messages[1]!.parts[0] as ToolPart;
          if (round % 2)
            Object.assign(part.state, { metadata: { output: `${round}` } });
          else
            engine.helpers.ses_help = [
              user("h1", "Suche die Stelle"),
              assistant(`h${round}`, []),
            ];
          return [];
        },
      },
    });

    const { outcome } = await drive(run, undefined, { seconds: 3_600 });

    expect(outcome).toEqual({ kind: "progress" });
    expect(engine.aborted).toEqual([]);
  });

  it("is taken for hanging while it only notes that the provider refuses", async () => {
    const engine = hanging("npm test");
    let polls = 0;
    const run = harness(engine, {
      deps: {
        notes: async () => {
          polls += 1;
          engine.messages[1]!.parts.push({
            id: `r${polls}`,
            messageID: "a1",
            type: "retry",
          });
          return [];
        },
      },
    });

    await drive(run, undefined, { seconds: 14 * 60 });

    expect(engine.aborted).toEqual(["ses_1"]);
  });

  it("gets the time it asked for a long command", async () => {
    const engine = hanging("npm run build", 30 * MINUTE);
    const run = harness(engine);

    const { outcome } = await drive(run, undefined, { seconds: 29 * 60 });

    expect(outcome).toEqual({ kind: "progress" });
    expect(engine.aborted).toEqual([]);
  });

  it("gets a new process when not even the stop gets through", async () => {
    const engine = hanging();
    engine.client.abort = async (session) => {
      engine.aborted.push(session);
    };
    const run = harness(engine);

    await drive(run, undefined, { seconds: 14 * 60 });

    expect(run.starts).toEqual([false, true]);
    expect(engine.prompts.at(-1)?.text).toBe(STALLED_TEXT);
  });
});

describe("a helper the engine gave a part of the work", () => {
  it("has its calls answered too, with what it wants to run", async () => {
    // Arrange
    const engine = fakeEngine();
    engine.busy = true;
    engine.messages = [user("u1", TASK), assistant("a1", [])];
    engine.helpers = {
      ses_help: [assistant("h1", [bash("h", "npm run lint", "running")])],
    };
    engine.asks = [
      { ...askFor("ask_h", "call_h", "npm run lint"), sessionID: "ses_help" },
    ];
    const calls: unknown[] = [];
    const run = harness(engine, {
      deps: {
        approve: async (call) => {
          calls.push(call);
          return "approved";
        },
      },
    });

    // Act
    await drive(run, undefined, { seconds: 5 });

    // Assert
    expect(calls).toEqual([
      {
        toolId: "workspace.run",
        input: expect.objectContaining({ args: ["-c", "npm run lint"] }),
      },
    ]);
    expect(engine.replies).toEqual([
      { id: "ask_h", reply: "once", message: undefined },
    ]);
  });
});
