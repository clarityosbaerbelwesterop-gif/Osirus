import { createHash, randomBytes } from "node:crypto";
import {
  EngineSessionMissing,
  EngineUnavailable,
  type EngineClient,
  type EngineMessage,
} from "./client";
import { deliveryProblem } from "../coding/run-report";
import {
  ENGINE_MODEL,
  engineRules,
  type EngineAction,
  type EngineRule,
} from "./config";
import {
  askAsToolCall,
  engineStep,
  finalAnswer,
  finishedParts,
  lastText,
  type EngineStep,
} from "./steps";

// One Code run on the engine, one slice at a time. The engine works on in
// the run's sandbox between slices; a slice attaches to it, records what it
// did as steps, answers the calls it waits on from Osirus's approvals,
// forwards what the person writes meanwhile, and yields before the slice
// ends. When the engine is done, Osirus delivers the work (a pull request
// on a new branch, through its own approval) and the stage completes.
//
// Everything here is the orchestration; the sandbox, the database and the
// approvals come in as dependencies (coding-engine.ts wires them), so the
// whole cycle is tested against a scripted engine.

export type EngineState = {
  v: 1;
  /** The engine's basic-auth password for this run; never shown. */
  password: string;
  sessionId?: string;
  /** The repository's absolute path in the sandbox. */
  root?: string;
  /** When the running engine got its relay grant (epoch ms). */
  grantAt?: number;
  rulesKey?: string;
  /** Parts already recorded as steps. */
  recorded: string[];
  /** The last note of the person already forwarded (event sequence). */
  notesSeen: number;
  restarts: number;
  reprompts: number;
  /** The call an approval was requested for, answered on resume. */
  pending?: { askId: string; toolId: string; input: Record<string, unknown> };
  /** At work, its result being checked, or being delivered. */
  phase: "work" | "check" | "deliver";
  /** The engine's message that ended the work now being checked. */
  finishedBy?: string;
  /**
   * What the check left to repair. The engine is told once; done is then
   * only a later message than the one that was checked (`after`).
   */
  repair?: { text: string; told: boolean; after: string | undefined };
  /** The working time ended before the engine was done. */
  unfinished?: boolean;
  /** How long the working engine has shown nothing new (`mark`), in ms. */
  quiet?: { mark: string; ms: number };
  /** Hung turns that were ended, and the steps done by the last of them. */
  stalls?: { count: number; steps: number };
  /** The engine was told that the run's working time ends soon. */
  wrapUp?: boolean;
  answer?: string;
  steps: number;
  /** File changes the engine made (edits and writes that went through). */
  edits: number;
  /** Slices in a row that ended in an unexpected error (coding-engine.ts). */
  errors: number;
};

export type ApprovalVerdict =
  "approved" | "pending" | { rejected: string | null } | { denied: string };

export type DeliveryResult =
  /** The pull request's address, when GitHub gave one. */
  { delivered: string | null } | "waiting" | "skipped" | { failed: string };

export type EngineDriverDeps = {
  /**
   * Attach to the engine, or start it (with a fresh relay grant) when none
   * answers or `restart` asks for it. `started` says a new process began.
   * `attachOnly` starts none: it throws when no engine answers.
   */
  start: (input: {
    restart: boolean;
    password: string;
    attachOnly?: boolean;
  }) => Promise<{ client: EngineClient; root: string; started: boolean }>;
  /** Osirus's decision for a workspace tool in this run, without input. */
  decide: (
    toolId: "workspace.replace" | "workspace.run",
  ) => Promise<EngineAction>;
  /** Osirus's answer to one exact call: policy, then the approvals. */
  approve: (call: {
    toolId: string;
    input: Record<string, unknown>;
  }) => Promise<ApprovalVerdict>;
  /**
   * Check the finished work before it is delivered: what the engine still
   * has to repair, or null when it can go out. Throws when the slice ends
   * first, and is asked again in the next one.
   */
  check?: () => Promise<string | null>;
  /**
   * Deliver the finished work; absent when this run does not deliver.
   * `edits` is how many file changes the engine made, `unfinished` that the
   * working time ended before it was done.
   */
  deliver?: (
    answer: string,
    edits: number,
    unfinished: boolean,
  ) => Promise<DeliveryResult>;
  /** The person's notes after this sequence. */
  notes: (after: number) => Promise<Array<{ sequence: number; text: string }>>;
  step: (step: EngineStep) => Promise<void>;
  /** A line for the person about the run itself. */
  tell?: (line: string) => Promise<void>;
  keepAlive?: () => Promise<void>;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

export type EngineOutcome =
  | { kind: "progress" }
  | { kind: "waiting" }
  | { kind: "complete"; answer: string }
  | { kind: "aborted" }
  /** The engine cannot do this run: the caller falls back to the loop. */
  | { kind: "unavailable"; reason: string };

const POLL_MS = 1_000;
const RULES_EVERY_MS = 5_000;
/** How long an ended turn may take to settle before the engine is prompted. */
const SETTLE_MS = 10_000;
const NOTES_EVERY_MS = 3_000;
const KEEPALIVE_EVERY_MS = 120_000;
/** A grant lives 12 hours; the engine gets a fresh one after 10. */
export const GRANT_REFRESH_MS = 10 * 60 * 60 * 1000;
/** Idle with no answer this long after a prompt: the prompt was lost. */
const LOST_PROMPT_MS = 45_000;
const MAX_RESTARTS = 2;
const MAX_REPROMPTS = 2;
const RECORDED_CAP = 4_000;
/** At work this long with nothing new from it, a turn hangs. */
export const STALL_MS = 12 * 60_000;
const STALL_LOOK_MS = 30_000;
/** A command may ask for more time than that, up to this much. */
const LONGEST_COMMAND_MS = 60 * 60_000;
/** Hanging this often in a row, the engine gives the run to the loop. */
const MAX_STALLS = 2;
/** A turn that did this many steps since it hung had recovered. */
const STALL_OVER_STEPS = 10;
/** So long before the working time ends the engine hears that it does. */
export const WRAP_UP_MS = 5 * 60_000;
/** What closing the work and delivering it need of a slice. */
export const CLOSE_ROOM_MS = 60_000;

export const CONTINUE_TEXT =
  "Die Arbeitsumgebung wurde neu gestartet. Mach dort weiter, wo du aufgehört hast: prüfe kurz den Stand der Dateien und schließe die Aufgabe ab.";

export const STALLED_TEXT =
  "Der letzte Schritt kam zu lange nicht voran und wurde abgebrochen. Wiederhole ihn nicht genauso: Starte Server und andere Programme, die nicht von selbst enden, im Hintergrund und gib langen Befehlen ein Zeitlimit. Mach dann dort weiter, wo du aufgehört hast.";

export const WRAP_UP_TEXT =
  "Die Arbeitszeit für diesen Lauf endet in wenigen Minuten. Beginne nichts Neues: bring die Änderungen in einen lauffähigen Zustand, führe die wichtigsten Tests aus und beende die Aufgabe mit einer kurzen Zusammenfassung, was fertig ist und was offen bleibt.";

/** The answer's first line when the time ended before the engine did. */
export const TIME_OVER_TEXT =
  "Die Arbeitszeit für diesen Lauf ist vorbei. Die Aufgabe ist noch nicht ganz fertig.";

export const RULES_TEXT =
  "Die Person hat die Berechtigungen geändert. Mach dort weiter, wo du aufgehört hast. Der zuletzt laufende Schritt wurde dabei abgebrochen; prüfe, ob er wiederholt werden muss.";

const STRICTNESS: Record<EngineAction, number> = { allow: 0, ask: 1, deny: 2 };

/** Whether any rule is stricter than the same permission's rule before. */
export function tightened(before: string | undefined, after: EngineRule[]) {
  if (!before) return false;
  let previous: EngineRule[];
  try {
    previous = JSON.parse(before) as EngineRule[];
  } catch {
    return false;
  }
  const actions = new Map(
    previous.map((rule) => [rule.permission, rule.action]),
  );
  return after.some(
    (rule) =>
      STRICTNESS[rule.action] >
      STRICTNESS[actions.get(rule.permission) ?? rule.action],
  );
}

export const RESUME_TEXT =
  "Hinweis: Die Arbeit an dieser Aufgabe wurde unterbrochen und ein Teil kann schon erledigt sein. Prüfe zuerst mit git status und git diff den Stand des Repositorys und mach dann dort weiter.";

export function newEngineState(): EngineState {
  return {
    v: 1,
    password: randomBytes(24).toString("base64url"),
    recorded: [],
    notesSeen: 0,
    restarts: 0,
    reprompts: 0,
    phase: "work",
    steps: 0,
    edits: 0,
    errors: 0,
  };
}

export function readEngineState(value: unknown): EngineState | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Partial<EngineState>;
  if (row.v !== 1 || typeof row.password !== "string") return undefined;
  return {
    ...newEngineState(),
    ...row,
    recorded: Array.isArray(row.recorded)
      ? row.recorded.slice(-RECORDED_CAP)
      : [],
  } as EngineState;
}

/** The longest time a running command was given, in ms. */
function commandTime(messages: EngineMessage[]) {
  const times = messages
    .flatMap((message) => message.parts)
    .map((part) => {
      const state = (part as { state?: { status?: string; input?: unknown } })
        .state;
      if (part.type !== "tool" || state?.status !== "running") return 0;
      return Number((state.input as { timeout?: unknown })?.timeout) || 0;
    });
  return Math.min(Math.max(0, ...times), LONGEST_COMMAND_MS);
}

/** What the engine is told when the person turned a call down. */
export function rejectionMessage(verdict: ApprovalVerdict) {
  if (typeof verdict === "object" && "denied" in verdict)
    return "Dieser Schritt ist in diesem Arbeitsbereich nicht erlaubt. Wähle einen anderen Weg oder beende die Aufgabe mit einer kurzen Zusammenfassung, was fehlt.";
  const adjustment =
    typeof verdict === "object" && "rejected" in verdict
      ? verdict.rejected
      : null;
  return adjustment
    ? `Die Person hat diesen Schritt abgelehnt und schreibt dazu: ${adjustment}`
    : "Die Person hat diesen Schritt abgelehnt. Wiederhole ihn nicht. Wähle einen anderen Weg oder beende die Aufgabe mit einer kurzen Zusammenfassung.";
}

/** The person's note, framed for the engine as coming from them. */
export function noteText(text: string) {
  return `Nachricht der Person, während du arbeitest (berücksichtige sie bei den nächsten Schritten): ${text}`;
}

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });

export async function driveEngine(input: {
  state: EngineState | undefined;
  /** The run's objective, for the session title. */
  title: string;
  /** The first message: the task and its context. */
  task: string;
  /** Leave the slice by then (epoch ms). */
  deadline: number;
  /** When the run's working time ends (epoch ms); absent when it does not. */
  workUntil?: number;
  signal: AbortSignal;
  /** Whether an abort is a pause or the slice's end, not a cancel. */
  isYield: (signal: AbortSignal) => boolean;
  deps: EngineDriverDeps;
}): Promise<{ outcome: EngineOutcome; state: EngineState }> {
  const { deps, signal } = input;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const state = input.state ?? newEngineState();
  const recorded = new Set(state.recorded);
  const done = (outcome: EngineOutcome) => {
    state.recorded = [...recorded].slice(-RECORDED_CAP);
    return { outcome, state };
  };

  const deliverPhase = async (): Promise<EngineOutcome> => {
    const answer = state.answer ?? "";
    if (!deps.deliver) return { kind: "complete", answer };
    const result = await deps.deliver(
      answer,
      state.edits,
      Boolean(state.unfinished),
    );
    if (result === "waiting") return { kind: "waiting" };
    if (typeof result === "object" && "failed" in result)
      return {
        kind: "complete",
        answer:
          `${answer}\n\nDer Pull Request konnte nicht geöffnet werden: ${deliveryProblem(result.failed)}`.trim(),
      };
    if (typeof result === "object" && result.delivered)
      return {
        kind: "complete",
        answer: `${answer}\n\nPull Request: ${result.delivered}`.trim(),
      };
    return { kind: "complete", answer };
  };

  // The engine says it is done: its work is checked, and either it repairs
  // what is red or the work goes out. Null when there is something to repair.
  const checkPhase = async (): Promise<EngineOutcome | null> => {
    const repair = (await deps.check?.()) ?? null;
    if (repair) {
      state.repair = { text: repair, told: false, after: state.finishedBy };
      state.phase = "work";
      return null;
    }
    state.repair = undefined;
    state.phase = "deliver";
    return deliverPhase();
  };

  // The work is done and only its delivery is open (waiting for the
  // person's approval): no engine needed, whatever became of its process.
  if (state.phase === "deliver") return done(await deliverPhase());
  // Nor for the checks a slice's end cut off; they run in the workspace.
  if (state.phase === "check") {
    const outcome = await checkPhase();
    if (outcome) return done(outcome);
  }

  const workOver = () =>
    input.workUntil !== undefined && now() >= input.workUntil;

  /** Every finished call becomes one step, once. */
  const record = async (messages: EngineMessage[]) => {
    for (const part of finishedParts(messages)) {
      if (recorded.has(part.id)) continue;
      recorded.add(part.id);
      const step = engineStep(part, state.root ?? "");
      if (!step) continue;
      await deps.step(step);
      state.steps += 1;
      if (
        step.outcome === "ok" &&
        (step.toolId === "workspace.replace" ||
          step.toolId === "workspace.write")
      )
        state.edits += 1;
    }
  };

  // Until the session is idle (bounded): a prompt right after an abort
  // hangs the engine (seen locally with its 1.19.6 server). False when it
  // still is not.
  const settle = async (engine: EngineClient, sessionId: string) => {
    for (let waited = 0; waited < SETTLE_MS; waited += 250) {
      if (!(await engine.status())[sessionId]) return true;
      await sleep(250, signal);
    }
    return false;
  };

  // The working time is over: the turn ends, and what is there gets
  // delivered with the engine's last words. Its part is best effort: the
  // work is in the files, and delivering them needs no engine.
  const closeWork = async (engine: EngineClient | null) => {
    const sessionId = state.sessionId;
    let answer = TIME_OVER_TEXT;
    if (engine && sessionId) {
      try {
        if ((await engine.status())[sessionId]) {
          await engine.abort(sessionId);
          await settle(engine, sessionId);
        }
        const messages = await engine.messages(sessionId);
        await record(messages);
        const final = finalAnswer(messages);
        const text = lastText(messages);
        if (final && !final.error && final.text) answer = final.text;
        else if (text)
          answer = `${TIME_OVER_TEXT} Das ist der letzte Stand:\n\n${text}`;
      } catch (error) {
        if (
          !(error instanceof EngineUnavailable) &&
          !(error instanceof EngineSessionMissing)
        )
          throw error;
      }
    }
    state.pending = undefined;
    state.repair = undefined;
    state.answer = answer;
    state.unfinished = answer.startsWith(TIME_OVER_TEXT);
    state.phase = "deliver";
    return deliverPhase();
  };

  if (workOver()) {
    const room = input.deadline - now();
    if (room < CLOSE_ROOM_MS) {
      // The next slice closes. Handing back at once would only have this
      // one claimed again and again until its time is up.
      await sleep(Math.max(0, room), signal);
      return done({ kind: "progress" });
    }
    const attached = state.sessionId
      ? await deps
          .start({
            restart: false,
            attachOnly: true,
            password: state.password,
          })
          .catch(() => null)
      : null;
    return done(await closeWork(attached?.client ?? null));
  }

  // Attach, or start the engine. A grant nearing its end gets renewed by a
  // restart; the session survives it on the sandbox's disk.
  const stale =
    state.grantAt !== undefined && now() - state.grantAt > GRANT_REFRESH_MS;
  let client: EngineClient;
  let root: string;
  let started: boolean;
  try {
    ({ client, root, started } = await deps.start({
      restart: stale,
      password: state.password,
    }));
  } catch (error) {
    return done({
      kind: "unavailable",
      reason: error instanceof Error ? error.message : "engine_start_failed",
    });
  }
  if (started) state.grantAt = now();
  state.root = root;

  // The person's permission as the engine's rules. The engine holds a
  // turn's rules until the turn ends: a looser switch needs nothing more
  // (what it still asks, Osirus answers from the new permission), a
  // stricter one ends the running turn and the work goes on under it.
  const applyRules = async () => {
    const rules = engineRules({
      edit: await deps.decide("workspace.replace"),
      bash: await deps.decide("workspace.run"),
    });
    const key = JSON.stringify(rules);
    const before = state.rulesKey;
    let continued = false;
    if (state.sessionId && key !== before) {
      const sessionId = state.sessionId;
      await client.updatePermission(sessionId, rules);
      state.rulesKey = key;
      if (tightened(before, rules) && (await client.status())[sessionId]) {
        await client.abort(sessionId);
        await settle(client, sessionId);
        await client.prompt(sessionId, {
          text: RULES_TEXT,
          model: ENGINE_MODEL,
        });
        continued = true;
      }
    }
    state.rulesKey = key;
    return { rules, continued };
  };

  const answerAsk = async (askId: string, verdict: ApprovalVerdict) => {
    if (verdict === "approved") await client.reply(askId, "once");
    else await client.reply(askId, "reject", rejectionMessage(verdict));
  };

  // A new session for the task; `resumed` when an earlier one was lost
  // with part of the work done.
  const openSession = async (resumed: boolean) => {
    state.sessionId = undefined;
    state.pending = undefined;
    // What the lost session was told of the time, this one never heard.
    state.wrapUp = undefined;
    const { rules } = await applyRules();
    const session = await client.createSession({
      title: input.title.slice(0, 120),
      permission: rules,
    });
    state.sessionId = session.id;
    await client.prompt(session.id, {
      text: [
        input.task,
        ...(resumed ? [RESUME_TEXT] : []),
        ...(state.repair ? [state.repair.text] : []),
      ].join("\n\n"),
      model: ENGINE_MODEL,
    });
    if (state.repair) state.repair.told = true;
  };
  const recover = async () => {
    if (state.restarts >= MAX_RESTARTS) return false;
    state.restarts += 1;
    await openSession(true);
    return true;
  };
  const restartEngine = async (text = CONTINUE_TEXT) => {
    ({ client } = await deps.start({
      restart: true,
      password: state.password,
    }));
    state.grantAt = now();
    try {
      await client.prompt(state.sessionId!, {
        text,
        model: ENGINE_MODEL,
      });
    } catch (error) {
      if (!(error instanceof EngineSessionMissing)) throw error;
      await openSession(true);
    }
  };
  const lost = () =>
    done({ kind: "unavailable", reason: "engine_session_lost" });

  try {
    if (!state.sessionId) await openSession(false);
    else {
      try {
        const { continued } = await applyRules();
        // The ended turn took the call it waited on with it; the turn under
        // the new rules asks again, and Osirus answers that ask.
        if (continued) state.pending = undefined;
        else if (started && !state.pending && state.repair?.told !== false)
          // A new process lost whatever turn the old one was in.
          await client.prompt(state.sessionId, {
            text: CONTINUE_TEXT,
            model: ENGINE_MODEL,
          });
      } catch (error) {
        if (!(error instanceof EngineSessionMissing)) throw error;
        if (!(await recover())) return lost();
      }
    }

    if (state.pending) {
      const pending = state.pending;
      const verdict = await deps.approve(pending);
      if (verdict === "pending") return done({ kind: "waiting" });
      state.pending = undefined;
      const open = (await client.asks()).some(
        (ask) => ask.id === pending.askId,
      );
      if (open) await answerAsk(pending.askId, verdict);
      else if (verdict === "approved")
        // The engine restarted and forgot the call: it asks again, and the
        // same call now finds its approval.
        await client
          .prompt(state.sessionId!, {
            text: CONTINUE_TEXT,
            model: ENGINE_MODEL,
          })
          .catch(() => undefined);
    }

    const tellRepair = async () => {
      if (!state.repair || state.repair.told) return;
      await client.prompt(state.sessionId!, {
        text: state.repair.text,
        model: ENGINE_MODEL,
      });
      state.repair.told = true;
    };
    await tellRepair();

    // Whether the working engine has shown nothing new for too long. Its
    // helpers work in sessions of their own: what they do counts too. Only
    // the time watched counts, not a pause between two slices.
    let lastLook = now();
    const hangs = async (
      status: Record<string, unknown>,
      messages: EngineMessage[],
    ) => {
      const elapsed = now() - lastLook;
      if (elapsed < STALL_LOOK_MS) return false;
      lastLook = now();
      const helpers = await Promise.all(
        Object.keys(status)
          .filter((id) => id !== state.sessionId)
          .map((id) => client.messages(id, 5).catch(() => [])),
      );
      const latest = [messages.slice(-5), ...helpers];
      const mark = createHash("sha1")
        // The engine's notes on a provider that refuses are no progress.
        .update(
          JSON.stringify(latest, (_key, value: unknown) =>
            Array.isArray(value)
              ? value.filter((item) => item?.type !== "retry")
              : value,
          ),
        )
        .digest("base64url");
      const ms = state.quiet?.mark === mark ? state.quiet.ms + elapsed : 0;
      state.quiet = { mark, ms };
      return ms >= Math.max(STALL_MS, commandTime(latest.flat()) + 60_000);
    };
    // End a turn that hangs and have the engine go on another way. False
    // when it hung before and got nowhere since.
    const endStall = async () => {
      const before = state.stalls;
      const count =
        before && state.steps - before.steps < STALL_OVER_STEPS
          ? before.count + 1
          : 1;
      state.stalls = { count, steps: state.steps };
      state.quiet = undefined;
      if (count >= MAX_STALLS) return false;
      await deps
        .tell?.("Ein Schritt kam nicht voran, Code versucht es anders")
        .catch(() => undefined);
      const sessionId = state.sessionId!;
      await client.abort(sessionId);
      if (!(await settle(client, sessionId))) {
        // Not even the abort got through: a new process, same session.
        if (state.restarts >= MAX_RESTARTS) return false;
        state.restarts += 1;
        await restartEngine(STALLED_TEXT);
        return true;
      }
      await client.prompt(sessionId, {
        text: [STALLED_TEXT, ...(state.repair ? [state.repair.text] : [])].join(
          "\n\n",
        ),
        model: ENGINE_MODEL,
      });
      return true;
    };

    let full = true;
    let failures = 0;
    let lastRules = now();
    let lastNotes = 0;
    let lastAlive = 0;
    let idleSince: number | null = null;

    for (;;) {
      if (signal.aborted) {
        if (input.isYield(signal)) return done({ kind: "progress" });
        await client.abort(state.sessionId!).catch(() => undefined);
        return done({ kind: "aborted" });
      }
      if (now() >= input.deadline) return done({ kind: "progress" });
      if (workOver() && input.deadline - now() >= CLOSE_ROOM_MS)
        return done(await closeWork(client));
      const sessionId = state.sessionId!;

      try {
        const [status, asks, messages] = await Promise.all([
          client.status(),
          client.asks(),
          client.messages(sessionId, full ? undefined : 40),
        ]);
        failures = 0;
        full = false;

        await record(messages);

        // The engine serves this run alone. A helper it gave a part of the
        // work asks from a session of its own, and waits like the rest.
        const ask =
          asks.find((candidate) => candidate.sessionID === sessionId) ??
          asks[0];
        if (ask) {
          idleSince = null;
          const call = askAsToolCall(
            ask,
            ask.sessionID === sessionId
              ? messages
              : await client.messages(ask.sessionID, 40).catch(() => []),
            root,
          );
          const verdict = await deps.approve(call);
          if (verdict === "pending") {
            state.pending = { askId: ask.id, ...call };
            return done({ kind: "waiting" });
          }
          await answerAsk(ask.id, verdict);
          continue;
        }

        if (!status[sessionId]) {
          const final = finalAnswer(messages);
          // Right after the repair was sent, the answer before it is still
          // the last one: that work was checked already.
          const news = final && final.id !== state.repair?.after;
          if (final && !final.error && (news || !state.repair)) {
            state.answer = final.text || "Die Arbeit ist abgeschlossen.";
            state.finishedBy = final.id;
            state.phase = "check";
            const outcome = await checkPhase();
            if (outcome) return done(outcome);
            await tellRepair();
            idleSince = null;
            continue;
          }
          if (final?.error && (news || !state.repair)) {
            // An aborted turn or a refusal the engine could not get past:
            // the loop takes over with its own handling.
            return done({
              kind: "unavailable",
              reason: `engine_turn_failed: ${final.error.name ?? "error"}`,
            });
          }
          idleSince ??= now();
          if (now() - idleSince > LOST_PROMPT_MS) {
            if (state.reprompts >= MAX_REPROMPTS)
              return done({ kind: "unavailable", reason: "engine_idle" });
            state.reprompts += 1;
            await client.prompt(sessionId, {
              text:
                state.repair?.text ??
                (state.steps ? CONTINUE_TEXT : input.task),
              model: ENGINE_MODEL,
            });
            idleSince = null;
          }
        } else {
          idleSince = null;
          if (await hangs(status, messages)) {
            if (!(await endStall()))
              return done({ kind: "unavailable", reason: "engine_stalled" });
            continue;
          }
        }

        if (
          input.workUntil !== undefined &&
          !state.wrapUp &&
          now() >= input.workUntil - WRAP_UP_MS
        ) {
          await client.prompt(sessionId, {
            text: WRAP_UP_TEXT,
            model: ENGINE_MODEL,
          });
          state.wrapUp = true;
          idleSince = null;
        }

        if (now() - lastNotes >= NOTES_EVERY_MS) {
          lastNotes = now();
          const notes = await deps.notes(state.notesSeen).catch(() => []);
          for (const note of notes) {
            if (note.sequence <= state.notesSeen) continue;
            await client.prompt(sessionId, {
              text: noteText(note.text),
              model: ENGINE_MODEL,
            });
            state.notesSeen = note.sequence;
            idleSince = null;
          }
        }
        if (now() - lastRules >= RULES_EVERY_MS) {
          lastRules = now();
          if ((await applyRules()).continued) idleSince = null;
        }
        if (deps.keepAlive && now() - lastAlive >= KEEPALIVE_EVERY_MS) {
          lastAlive = now();
          await deps.keepAlive().catch(() => undefined);
        }
      } catch (error) {
        if (error instanceof EngineSessionMissing) {
          if (!(await recover())) return lost();
          full = true;
          idleSince = null;
          continue;
        }
        if (!(error instanceof EngineUnavailable)) throw error;
        failures += 1;
        if (failures >= 3) {
          if (state.restarts >= MAX_RESTARTS)
            return done({ kind: "unavailable", reason: "engine_unresponsive" });
          state.restarts += 1;
          await restartEngine();
          failures = 0;
          full = true;
        }
      }
      await sleep(POLL_MS, signal);
    }
  } catch (error) {
    if (signal.aborted && input.isYield(signal))
      return done({ kind: "progress" });
    if (error instanceof EngineUnavailable)
      return done({ kind: "unavailable", reason: error.message });
    throw error;
  }
}
