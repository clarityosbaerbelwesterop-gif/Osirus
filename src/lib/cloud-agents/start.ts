import "server-only";
import type { ProductIdentity } from "@/lib/auth/bootstrap";
import { quotaMessageDe } from "@/lib/billing/quota";
import { COMPUTER_REPOSITORY } from "@/lib/coding/computer-project";
import { repositoryInObjective } from "@/lib/coding/repository-ref";
import { mayWork } from "@/lib/byok/carry-on";
import { modelAccessFor } from "@/lib/gateway/access";
import { RuntimeRepository } from "@/lib/runtime/repository";
import type { StartedRun, StartRefusal } from "@/lib/runtime/start";
import { runObjective, titleFromGoal, type WorkPlace } from "./goal";
import { cloudAgentAllowance, type CloudAgentAllowance } from "./limits";
import { settleCloudAgentRun } from "./settle";
import {
  bindRun,
  loadCloudAgent,
  releasePlace,
  reserveCloudAgent,
  reserveNextRun,
  type Origin,
  type RunSettings,
} from "./store";

// Starting a cloud agent, and writing to one that is done.
//
// A place among the agents that may work at once is taken first, then the run
// is started with every check any other start makes (runtime/start.ts). The
// run needs no browser: `work` drives it after the response, and the
// scheduler goes on from there.

export type CloudAgentUser = { email: string | null; emailVerified?: boolean };

export type Refusal = {
  ok: false;
  status: number;
  error: string;
  /** In the person's words, with what they can do. */
  message: string;
};

export type CloudAgentStarted = {
  ok: true;
  cloudAgentId: string;
  /** The first slice of the work, for after the response; null when nothing new started. */
  work: (() => Promise<void>) | null;
};

const refuse = (status: number, error: string, message: string): Refusal => ({
  ok: false,
  status,
  error,
  message,
});

export const NOT_FOUND = refuse(
  404,
  "not_found",
  "Diesen Cloud Agent gibt es nicht mehr.",
);

async function allowanceOf(
  identity: ProductIdentity,
  user: CloudAgentUser,
): Promise<{ ok: true; allowance: CloudAgentAllowance } | Refusal> {
  const access = await modelAccessFor({ userId: identity.userId, ...user });
  if (access.quota && !(await mayWork(identity, access)))
    return refuse(
      access.quota.reason === "no_subscription" ? 402 : 429,
      access.quota.reason === "no_subscription"
        ? "subscription_required"
        : "quota_exhausted",
      quotaMessageDe(access.quota),
    );
  return { ok: true, allowance: cloudAgentAllowance(access) };
}

function busy(allowance: CloudAgentAllowance): Refusal {
  const { atOnce, demo } = allowance;
  return refuse(
    409,
    "too_many_at_once",
    demo
      ? "Dein Demo-Agent arbeitet noch. Warte, bis er fertig ist, oder stoppe ihn. Mit einem bezahlten Plan arbeiten mehrere gleichzeitig."
      : `In deinem Plan ${atOnce === 1 ? "arbeitet ein Cloud Agent" : `arbeiten bis zu ${atOnce} Cloud Agents gleichzeitig`}, und so viele sind gerade unterwegs. Warte, bis einer fertig ist, oder stoppe einen.`,
  );
}

function demoUsed(freeAt: string): Refusal {
  const when = new Intl.DateTimeFormat("de-DE", {
    timeZone: "Europe/Berlin",
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(freeAt));
  return refuse(
    429,
    "demo_used",
    `Deine Demo ist für heute verbraucht. Die nächste kannst du ab ${when} Uhr starten. Mit einem bezahlten Plan startest du sofort weitere.`,
  );
}

/** The shared start's refusal; some of them carry only a code. */
function startRefused(refusal: StartRefusal): Refusal {
  const { error, message } = refusal.body;
  const code = typeof error === "string" ? error : "not_started";
  if (typeof message === "string") return refuse(refusal.status, code, message);
  if (code === "rate_limited")
    return refuse(
      429,
      code,
      "Das waren viele Starts kurz hintereinander. Warte eine Minute und versuch es noch einmal.",
    );
  // A refusal of the run itself is worded where its code would be.
  return refuse(
    refusal.status,
    /\s/.test(code) ? "not_started" : code,
    /\s/.test(code)
      ? code
      : "Der Cloud Agent konnte nicht starten. Versuch es gleich noch einmal.",
  );
}

async function startRun(input: {
  identity: ProductIdentity;
  user: CloudAgentUser;
  allowance: CloudAgentAllowance;
  cloudAgentId: string;
  requestId: string;
  sessionId: string | null;
  text: string;
  place: WorkPlace;
  settings: RunSettings;
}): Promise<CloudAgentStarted | Refusal> {
  const { identity, place, settings, cloudAgentId } = input;
  const objective = runObjective(input.text, place);
  const { startProductRun } = await import("@/lib/runtime/start");
  let started: StartRefusal | StartedRun;
  try {
    started = await startProductRun({
      identity,
      user: input.user,
      data: {
        objective,
        requestId: input.requestId,
        sessionId: input.sessionId,
        regenerate: false,
        surface: "coding",
        mode: "coding",
        coding: {
          ...(place.kind === "code"
            ? { repository: place.repository!, branch: place.branch! }
            : { repository: COMPUTER_REPOSITORY, branch: "main" }),
          permission: settings.permission,
          ...(settings.model ? { model: settings.model } : {}),
          ...(settings.effort
            ? { effort: settings.effort, effortChosen: true }
            : {}),
        },
      },
    });
  } catch (error) {
    await releasePlace(identity, cloudAgentId).catch(() => undefined);
    throw error;
  }
  if (!started.ok) {
    await releasePlace(identity, cloudAgentId);
    return startRefused(started);
  }
  // From here on there is a run. Should its agent not learn of it now, the
  // scheduler puts the two together (settle.ts).
  await bindRun(identity, {
    cloudAgentId,
    runId: started.runId,
    sessionId: started.sessionId,
    demo: input.allowance.demo,
  });
  const run = started;
  return {
    ok: true,
    cloudAgentId,
    work: run.created
      ? () => driveRun({ identity, started: run, objective })
      : null,
  };
}

/**
 * The run's first slice, then the scheduler while there is work -- as for a
 * run whose browser went away -- and its end told if this was all of it.
 */
async function driveRun(input: {
  identity: ProductIdentity;
  started: StartedRun;
  objective: string;
}) {
  const { identity, started, objective } = input;
  const { executeRuntimeRun } = await import("@/lib/runtime/executor");
  await executeRuntimeRun({
    identity,
    runId: started.runId,
    sessionId: started.sessionId,
    objective,
    capabilities: started.capabilities,
    emit: () => undefined,
    correlationId: started.runId,
    attachments: started.attachments,
    mode: "coding",
    pinnedModel: started.pinnedModel,
    modelAuto: started.modelAuto,
    codeMode: started.codeMode,
  }).catch(() => undefined);
  const { continueInBackground } =
    await import("@/lib/runtime/background-kick");
  await continueInBackground({ userId: identity.userId, runId: started.runId });
  await settleCloudAgentRun(identity, started.runId).catch(() => false);
}

/** Hand a goal to a new cloud agent. One request starts one agent. */
export async function startCloudAgent(input: {
  identity: ProductIdentity;
  user: CloudAgentUser;
  requestId: string;
  goal: string;
  title?: string | null;
  /** Null: an empty computer of its own. */
  repository: { url: string; branch: string } | null;
  settings: RunSettings;
  /** The bot that asked for it, with the person's approval. */
  origin?: Origin | null;
}): Promise<CloudAgentStarted | Refusal> {
  const { identity, goal } = input;
  const allowed = await allowanceOf(identity, input.user);
  if (!allowed.ok) return allowed;
  const { allowance } = allowed;
  const place: WorkPlace = input.repository
    ? {
        kind: "code",
        repository: input.repository.url,
        branch: input.repository.branch,
      }
    : {
        kind: "task",
        // A public repository the goal names is on the computer.
        repository: repositoryInObjective(goal),
        branch: null,
      };
  const reserved = await reserveCloudAgent(identity, allowance, {
    ...place,
    requestId: input.requestId,
    title: input.title?.trim().slice(0, 200) || titleFromGoal(goal),
    goal,
    origin: input.origin ?? null,
  });
  if (reserved.outcome === "busy") return busy(allowance);
  if (reserved.outcome === "used") return demoUsed(reserved.freeAt);
  if (reserved.outcome === "known")
    return { ok: true, cloudAgentId: reserved.cloudAgentId, work: null };
  return startRun({
    identity,
    user: input.user,
    allowance,
    cloudAgentId: reserved.cloudAgentId,
    requestId: input.requestId,
    sessionId: null,
    text: goal,
    place,
    settings: input.settings,
  });
}

/**
 * Write to an agent that is done, failed or was stopped: a further run in the
 * same conversation, with the settings of the last one unless they are
 * changed. An agent whose very first start broke off starts here again.
 */
export async function continueCloudAgent(input: {
  identity: ProductIdentity;
  user: CloudAgentUser;
  cloudAgentId: string;
  requestId: string;
  text: string;
  settings?: Partial<RunSettings>;
}): Promise<CloudAgentStarted | Refusal> {
  const { identity, cloudAgentId, requestId } = input;
  const agent = await loadCloudAgent(identity, cloudAgentId);
  if (!agent) return NOT_FOUND;
  // Sent twice (a repeated click, a retried request): it runs already.
  const known = await new RuntimeRepository(identity.userId).findRunByRequestId(
    identity.workspaceId,
    requestId,
  );
  if (known) return { ok: true, cloudAgentId, work: null };
  const allowed = await allowanceOf(identity, input.user);
  if (!allowed.ok) return allowed;
  const { allowance } = allowed;
  const outcome = await reserveNextRun(identity, allowance, cloudAgentId);
  if (outcome === "missing") return NOT_FOUND;
  if (outcome === "working")
    return refuse(
      409,
      "still_working",
      "Er arbeitet noch. Warte, bis er fertig ist, oder stoppe ihn zuerst.",
    );
  if (outcome === "busy") return busy(allowance);
  return startRun({
    identity,
    user: input.user,
    allowance,
    cloudAgentId,
    requestId,
    sessionId: agent.sessionId,
    text: input.text,
    place: agent,
    settings: { ...agent.settings, ...input.settings },
  });
}
