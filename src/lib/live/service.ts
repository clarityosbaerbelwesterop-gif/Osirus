import "server-only";
import type { ProductIdentity } from "../auth/bootstrap";
import { quotaMessageDe, serializeQuota } from "../billing/quota";
import { modelAccessFor, type ModelAccess } from "../gateway/access";
import type { SandboxDriver, SandboxHandle } from "../sandbox/driver";
import type { PersonInput } from "./action";
import { liveModels } from "./decide";
import { liveLimits } from "./limits";
import {
  AddressRefused,
  findMachine,
  machineName,
  MachineGone,
  order,
  removeMachine,
  type Command,
} from "./machine";
import type { Reply } from "./page";
import {
  closeStale,
  createSession,
  demoAgainAt,
  endSession,
  loadSession,
  markPersonal,
  openSession,
  takeControl,
  viewOf,
  type LiveRow,
} from "./store";
import {
  FRAME_SIZES,
  type Frame,
  type InputAnswer,
  type LiveView,
  type Shape,
  type StartRefusal,
} from "./view";

// What the routes do besides the loop: starting and stopping a session, and
// the clicks and keys of a person who holds the controls.

type User = { id: string; email: string | null; emailVerified?: boolean };

export const accessOf = (user: User) =>
  modelAccessFor({
    userId: user.id,
    email: user.email,
    emailVerified: user.emailVerified,
  });

/** Without usage windows (a test installation) everybody counts as Pro. */
export const limitsFor = (access: ModelAccess) =>
  access.unlimited
    ? liveLimits(null, true)
    : access.quota
      ? liveLimits(access.quota.plan)
      : liveLimits("pro");

const clearAway = (
  identity: ProductIdentity,
  driver: SandboxDriver,
  id: string,
) => removeMachine(driver, machineName(identity.userId, id)).catch(() => false);

/** The open session of this person, after what is over has been closed. */
export async function currentSession(
  identity: ProductIdentity,
  driver: SandboxDriver,
): Promise<LiveView | null> {
  const over = await closeStale(identity);
  await Promise.all(over.map((id) => clearAway(identity, driver, id)));
  const row = await openSession(identity);
  return row ? viewOf(row) : null;
}

export type Started =
  | { ok: true; session: LiveView }
  | { ok: false; status: number; body: StartRefusal; retryAfterMs?: number };

export async function startSession(
  user: User,
  identity: ProductIdentity,
  driver: SandboxDriver,
  input: { goal: string; shape: Shape },
): Promise<Started> {
  const open = await currentSession(identity, driver);
  if (open)
    return {
      ok: false,
      status: 409,
      body: {
        error: "session_open",
        message: "Du hast schon eine laufende Sitzung.",
        session: open,
      },
    };

  const access = await accessOf(user);
  const limits = limitsFor(access);
  const { models } = await liveModels(identity, access, limits.costUsd);
  // A spent budget is no reason to refuse when an own key does the thinking.
  if (!models.length) {
    const { quota } = access;
    if (quota && !quota.allowed)
      return {
        ok: false,
        status: quota.reason === "no_subscription" ? 402 : 429,
        retryAfterMs: quota.retryAfterMs,
        body: {
          error:
            quota.reason === "no_subscription"
              ? "subscription_required"
              : "quota_exhausted",
          message: quotaMessageDe(quota),
          quota: serializeQuota(quota),
        },
      };
    return {
      ok: false,
      status: 503,
      body: {
        error: "no_models",
        message:
          "Osirus ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen.",
      },
    };
  }
  if (!driver.availability().configured)
    return {
      ok: false,
      status: 503,
      body: {
        error: "computer_unavailable",
        message:
          "Der Cloud-Computer ist gerade nicht verfügbar. Versuch es später noch einmal.",
      },
    };

  const row = await createSession(identity, {
    goal: input.goal,
    plan: access.unlimited ? "owner" : (access.quota?.plan ?? "pro"),
    limits,
    ...FRAME_SIZES[input.shape],
  });
  if (row) return { ok: true, session: viewOf(row) };
  // Somebody was faster: a second window, or the demo is used.
  const other = await openSession(identity);
  if (other)
    return {
      ok: false,
      status: 409,
      body: {
        error: "session_open",
        message: "Du hast schon eine laufende Sitzung.",
        session: viewOf(other),
      },
    };
  const again = await demoAgainAt(identity);
  return {
    ok: false,
    status: 429,
    retryAfterMs: again ? Math.max(0, again.getTime() - Date.now()) : undefined,
    body: {
      error: "demo_used",
      message:
        "Die Demo von Osirus Live gibt es einmal in 24 Stunden. In den bezahlten Plänen startest du, sooft du willst.",
      ...(again ? { again: again.toISOString() } : {}),
    },
  };
}

export async function stopSession(
  identity: ProductIdentity,
  driver: SandboxDriver,
  id: string,
): Promise<LiveRow | null> {
  const row = await endSession(identity, id, "stopped");
  if (row) await clearAway(identity, driver, id);
  return row ?? loadSession(identity, id);
}

// ---------------------------------------------------- the person's own hand

const HANDLE_MS = 60_000;
/** The computers of the last minute: a click does not first ask for its own. */
const handles = new Map<string, { machine: SandboxHandle; until: number }>();

async function handleOf(driver: SandboxDriver, name: string) {
  const known = handles.get(name);
  if (known && known.until > Date.now()) return known.machine;
  const machine = await findMachine(driver, name);
  if (handles.size > 200) handles.clear();
  handles.set(name, { machine, until: Date.now() + HANDLE_MS });
  return machine;
}

async function byHand(
  identity: ProductIdentity,
  driver: SandboxDriver,
  row: LiveRow,
  command: Command & { accept?: string[]; known?: string },
): Promise<Reply> {
  const name = machineName(identity.userId, row.id);
  const input = { by: "person" as const, word: row.revision };
  try {
    return await order(await handleOf(driver, name), { ...command, ...input });
  } catch (error) {
    if (error instanceof AddressRefused) throw error;
    // It may have happened: only a look follows, never the same thing twice.
    handles.delete(name);
    try {
      const look = await order(await handleOf(driver, name), {
        do: "look",
        ...input,
      });
      return look.status === "stale" ? look : { ...look, status: "failed" };
    } catch {
      handles.delete(name);
      throw new MachineGone("no_answer");
    }
  }
}

const frameOf = (reply: Reply): Frame => ({
  image: reply.image ?? null,
  hash: reply.hash,
  shot: reply.shot,
  url: reply.url,
  title: reply.title,
  field: reply.field
    ? {
        secret: reply.field.secret !== null,
        multiline: reply.field.multiline,
      }
    : null,
});

/**
 * The person takes the controls. The computer hears of it before the answer
 * is given: from then on it refuses whatever was planned before.
 */
export async function takeOver(
  identity: ProductIdentity,
  driver: SandboxDriver,
  id: string,
): Promise<{ session: LiveView; frame: Frame | null } | null> {
  const row = await takeControl(identity, id);
  if (!row) return null;
  const reply = await byHand(identity, driver, row, { do: "look" }).catch(
    () => null,
  );
  return {
    session: viewOf(row),
    frame: reply && reply.status !== "stale" ? frameOf(reply) : null,
  };
}

export type HandResult =
  | { ok: true; answer: InputAnswer }
  | { ok: false; reason: "not_found" | "not_in_control" | "gone" };

const PROBLEMS: Partial<Record<Reply["status"], string>> = {
  failed: "Das hat nicht geklappt. Versuch es noch einmal.",
  unreachable: "Diese Seite ist nicht erreichbar.",
};

export async function personActs(
  identity: ProductIdentity,
  driver: SandboxDriver,
  id: string,
  input: PersonInput,
  known: string | undefined,
): Promise<HandResult> {
  const row = await loadSession(identity, id);
  if (!row) return { ok: false, reason: "not_found" };
  // The session may have noticed first that its computer is gone.
  if (row.end_reason === "gone") return { ok: false, reason: "gone" };
  if (row.ended_at || row.control !== "person")
    return { ok: false, reason: "not_in_control" };
  // Before it is typed: from now on Osirus treats every page as signed in.
  if (input.do === "text") await markPersonal(identity, id);
  let reply: Reply;
  try {
    reply = await byHand(identity, driver, row, { ...input, known });
  } catch (error) {
    if (error instanceof AddressRefused)
      return {
        ok: true,
        answer: {
          frame: null,
          asked: null,
          choices: null,
          problem: "Diese Adresse lässt sich hier nicht öffnen.",
        },
      };
    if (!(error instanceof MachineGone)) throw error;
    await endSession(identity, id, "gone");
    return { ok: false, reason: "gone" };
  }
  // The person has given the controls back in the meantime.
  if (reply.status === "stale") return { ok: false, reason: "not_in_control" };
  return {
    ok: true,
    answer: {
      frame: frameOf(reply),
      asked: reply.asked ?? null,
      choices: reply.choices ?? null,
      problem: PROBLEMS[reply.status] ?? null,
    },
  };
}
