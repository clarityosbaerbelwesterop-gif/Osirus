import { timingSafeEqual } from "node:crypto";
import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { env } from "@/lib/env";
import { claimNextStage, nextProductRetryInMs } from "@/lib/runtime/dispatch";
import {
  enforceRateLimit,
  RateLimitError,
  RateLimitUnavailableError,
} from "@/lib/security/rate-limit";
import {
  BACKGROUND_BUDGET,
  chainDecision,
  isProductStage,
  TICK_SLICE,
} from "@/lib/runtime/background";
import { budgetStopReason } from "@/lib/runtime/settlement";
import { driveSlices, finalizeRun } from "@/lib/runtime/worker";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

// Recovery for work nobody is holding.
//
// The request path drives its own run while the browser is connected. This
// route exists for everything else: a closed tab, a killed function, a deploy
// landing mid-run. It claims across tenants, which is why it executes each
// stage under the identity recorded on the claimed run rather than under any
// caller identity of its own.
//
// It is never open. hasSameOrigin cannot be used here -- a cron sends no
// Origin header and that helper fails closed on a missing one -- so the route
// authenticates on a shared secret instead, and refuses every request when
// that secret is unset.

const HEADER = "x-osirus-scheduler-secret";

// Vercel Cron invokes with GET and cannot set a custom header; what it does
// set is `Authorization: Bearer $CRON_SECRET`. The configuration sync writes
// the same value to CRON_SECRET and OSIRUS_SCHEDULER_SECRET, so both forms
// carry the same secret and neither widens who may call this route.
const BEARER = /^Bearer\s+(.+)$/i;

/** Bounded per invocation so one tick cannot monopolise a function slot. */
const MAX_STAGES_PER_TICK = 12;

/**
 * A person's parked stage due within this is waited for (in this tick and,
 * past its budget, the next): a provider's refusal parks a stage for minutes,
 * a spent 5-hour quota for up to five hours. It was ten minutes: past that
 * the chain ended, and a run whose page was closed sat until the daily cron.
 * A week's quota is not waited for: its stage is parked for six hours at a
 * time (models/provider.ts), just beyond this.
 */
const PRODUCT_RETRY_HORIZON_MS = 5.25 * 60 * 60 * 1000;
const MAX_RUNS_PER_TICK = 6;

function matches(supplied: string, expected: string) {
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  // timingSafeEqual throws on a length mismatch. Comparing the expected value
  // with itself keeps the work constant so the rejection path does not run
  // measurably faster than the accepting one.
  if (a.length !== b.length) {
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

/** The hourly pulse workflow sends a GitHub OIDC token in this header. */
const OIDC_HEADER = "x-osirus-github-oidc";

async function authorized(request: Request) {
  const expected = env.OSIRUS_SCHEDULER_SECRET;
  if (!expected) return false;

  const header = request.headers.get(HEADER);
  if (header) return matches(header, expected);

  const bearer = BEARER.exec(request.headers.get("authorization") ?? "");
  if (bearer?.[1]) return matches(bearer[1], expected);

  // No shared secret: accept only a GitHub-signed token for this
  // repository's pulse workflow on main (see security/github-oidc.ts).
  const oidc = request.headers.get(OIDC_HEADER);
  if (oidc && oidc.length < 8_192) {
    const { verifyGithubOidc } = await import("@/lib/security/github-oidc");
    return (await verifyGithubOidc(oidc)).ok;
  }

  return false;
}

/** Matches the settings ceiling for dailyChainedTicks; stops every chain. */
const MAX_CHAIN = 288;

async function tick(request: Request) {
  // The platform's 300 s count from here, so the tick's budget does too.
  const startedAt = Date.now();
  if (!env.OSIRUS_SCHEDULER_SECRET) {
    // Unconfigured means unavailable, never open.
    return Response.json(
      { error: "scheduler_not_configured" },
      { status: 503 },
    );
  }
  if (!(await authorized(request))) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  try {
    await enforceRateLimit({
      subject: "scheduler",
      route: "scheduler.tick",
      limit: 60,
    });
  } catch (error) {
    if (error instanceof RateLimitError) {
      return Response.json({ error: "rate_limited" }, { status: 429 });
    }
    if (error instanceof RateLimitUnavailableError) {
      return Response.json({ error: "service_unavailable" }, { status: 503 });
    }
    throw error;
  }

  // A chained tick is started by the previous tick, which lets go of the
  // request after a few seconds; its work must not stop when it does. Every
  // other caller's disconnect still stops the work, as before.
  const chainHeader = request.headers.get("x-osirus-chain");
  const chain = /^\d{1,4}$/.test(chainHeader ?? "") ? Number(chainHeader) : 0;
  const controller = new AbortController();
  if (!chainHeader)
    request.signal.addEventListener(
      "abort",
      () => controller.abort(new Error("request_aborted")),
      { once: true },
    );
  // The claim loop takes no stage after the deadline, and a model or tool
  // call still in flight at it is ended here; the arms keep its work for the
  // next tick (arms/base.ts SLICE_DEADLINES). Live 2026-12-07 a chained tick
  // ended none: a long call ran on until the platform ended the function at
  // 300 s, nothing was checkpointed, and the next tick -- asked for at the
  // end -- was never asked for.
  const deadlineAt = startedAt + TICK_SLICE.budgetMs;
  const budget = setTimeout(
    () => controller.abort(new Error(BACKGROUND_BUDGET)),
    Math.max(0, deadlineAt - Date.now()),
  );

  // Scheduled automations whose window has come start first, so the claim
  // loop below executes them in this same tick.
  const { startDueAutomations } = await import("@/lib/automations/store");
  const automationsStarted = await startDueAutomations(5).catch(
    () => [] as string[],
  );

  // The bots' routines are started by delayed messages, not by this tick.
  // Once a day it sends the ones for the coming day, and again for any whose
  // message got lost.
  const { armRoutines } = await import("@/lib/agents/routine-wake");
  const routinesArmed = await armRoutines().catch(() => 0);

  // Runs nothing else will close: a plan that died midway, or a run whose
  // stages all settled while its worker went away.
  const {
    recoverStuckRuns,
    closeAbandonedWaits,
    closeFailedRuns,
    settleStaleCancellations,
  } = await import("@/lib/runtime/recovery");
  const recovered = await recoverStuckRuns(10).catch(() => []);
  // Runs whose cancel nobody acknowledged: the page that would have settled
  // them was closed.
  const cancelled = await settleStaleCancellations(10).catch(() => []);
  // Runs waiting on an approval that expired a day ago, or paused for a week.
  const abandoned = await closeAbandonedWaits(10).catch(() => []);
  // Workspaces of runs that are over, the ones closed just above included:
  // each keeps an ~850 MB snapshot, and a full snapshot storage stopped every
  // Code run (coding/release.ts). Also retries a delete that failed when its
  // run settled. Ten a tick: the Vercel cron is the one tick a day left.
  const { releaseSettledWorkspaces } = await import("@/lib/coding/release");
  const { resolveSandbox } = await import("@/lib/sandbox");
  const workspacesReleased = await resolveSandbox()
    .then((driver) => releaseSettledWorkspaces({ driver, limit: 10 }))
    .catch(() => [] as string[]);
  // Storage limitation (Art. 5(1)(e) GDPR): counters, hashes and proofs
  // whose period is over are deleted.
  const { applyRetention } = await import("@/lib/privacy/retention");
  const retention = await applyRetention().catch(() => ({}));
  // Stored credentials sealed before crypto v2, or under a rotated key.
  const { resealLegacySecrets } = await import("@/lib/connectors/reseal");
  const resealed = await resealLegacySecrets().catch(() => ({}));
  // The OpenRouter credit that pays the paid models: the owners hear about
  // it once a day before it runs out (billing/economics.ts).
  const { checkProviderCredit } = await import("@/lib/billing/economics");
  const credit = await checkProviderCredit().catch(() => null);
  // UnoRouter's the same way (when its access token is set).
  const unoCredit = await checkProviderCredit(new Date(), "unorouter").catch(
    () => null,
  );

  const workerId = `scheduler:${randomUUID()}`;

  // The Intelligence Foundry's bounded step: collect settled trials, start
  // the next one, advance the research cycle. Its trials are runs below
  // product priority, driven by the claim loop below after customer work.
  // A Foundry failure is contained here and never stops the tick.
  const { runFoundryTick } =
    await import("@/lib/intelligence/production/runner");
  const foundry = await runFoundryTick({
    owner: workerId,
    signal: controller.signal,
  }).catch(() => null);

  const { runCapabilityPulseTick } =
    await import("@/lib/agent/pulse/scheduler");
  const pulse = await runCapabilityPulseTick({
    owner: workerId,
    signal: controller.signal,
  }).catch(() => null);
  // The hourly Recursive Intelligence Cycle: self-test, self-play, red
  // attacks, gaps, hypotheses and decisions over osirus_intel, tenantless.
  // Contained like the Foundry and the pulse: its failure never stops the
  // tick, and it is a phase of this tick, not a second scheduler.
  const { runRsiTick } = await import("@/lib/intelligence/rsi/scheduler");
  const rsi = await runRsiTick({
    owner: workerId,
    signal: controller.signal,
  }).catch(() => null);
  const touched = new Map<
    string,
    { userId: string; organizationId: string; workspaceId: string }
  >();
  let claimed = 0;
  let completed = 0;
  let failed = 0;
  let waitedForRetry = false;
  /** Stages of people's runs (not strategy trials) moved in this tick. */
  let productMoved = 0;

  // One claim across all runs tells us both whether there is work and whose it
  // is. The run is then drained on its own, so a single busy run cannot starve
  // the rest of the queue within one tick.
  while (
    touched.size < MAX_RUNS_PER_TICK &&
    claimed < MAX_STAGES_PER_TICK &&
    Date.now() < deadlineAt &&
    !controller.signal.aborted
  ) {
    const probe = await claimNextStage({ workerId, leaseSeconds: 60 });
    if (!probe) {
      // A person's run waiting out a provider's refusal (about a minute):
      // wait here and claim it then. Ending the tick would end the chain,
      // and nothing else drives a run whose page was closed.
      // A wait longer than this tick has left goes on in the next one (the
      // chain below), so every tick in such a chain spends its time waiting,
      // never spinning.
      const retryIn = await nextProductRetryInMs().catch(() => null);
      const left = deadlineAt - Date.now() - 20_000;
      if (
        retryIn !== null &&
        retryIn <= PRODUCT_RETRY_HORIZON_MS &&
        left > 1_000 &&
        !controller.signal.aborted
      ) {
        const wait = Math.min(retryIn + 250, left);
        await new Promise((resolve) => setTimeout(resolve, wait));
        waitedForRetry = true;
        if (wait > retryIn) continue;
      }
      break;
    }

    const identity = {
      userId: probe.requestedBy,
      organizationId: probe.organizationId,
      workspaceId: probe.workspaceId,
    };
    touched.set(probe.runId, identity);

    // The probe already holds a lease on this stage; release it by letting it
    // expire is wasteful, so hand the run to the drive loop which will pick up
    // the next stage, and settle this one first.
    const { executeClaimedStage } = await import("@/lib/runtime/worker");
    const settled = await executeClaimedStage({
      work: probe,
      identity,
      leaseSeconds: 60,
      signal: controller.signal,
      deadlineAt,
    });
    claimed += 1;
    if (settled.outcome.kind === "COMPLETE") completed += 1;
    if (settled.outcome.kind === "FAILED") failed += 1;

    // The probe settled outside the slice loop. Its attempt was charged with
    // its checkpoint; if that charge crossed a ceiling, do not claim another.
    const probeStop = budgetStopReason(settled.outcome, settled.budget);
    if (probeStop) {
      await finalizeRun({
        identity,
        runId: probe.runId,
        exhausted: probeStop,
      }).catch(() => undefined);
      continue;
    }

    const slice = await driveSlices({
      runId: probe.runId,
      workerId,
      deadlineAt,
      signal: controller.signal,
      identity,
      maxStages: MAX_STAGES_PER_TICK - claimed,
    });
    if (isProductStage(probe.stageInput)) productMoved += 1 + slice.claimed;
    claimed += slice.claimed;
    completed += slice.completed;
    failed += slice.failed;

    await finalizeRun({
      identity,
      runId: probe.runId,
      exhausted: slice.exhausted,
    }).catch(() => undefined);
  }

  clearTimeout(budget);

  // A claim that ended a stage at its limit handed out nothing of that run,
  // so the loop above never touched it. Nobody else would close it today.
  const closedFailed = await closeFailedRuns(10).catch(() => [] as string[]);

  // Keep going while there is Foundry work that moved in this tick: another
  // tick is requested from the server, after this response, within the
  // day's continuation envelope. A tick that moved nothing (every Foundry
  // stage parked on a provider refusal, say) ends the chain; the daily cron
  // starts the next one.
  // The chain number is a hard backstop as well: even if the day's ledger
  // could not be charged, no chain outlives the largest daily envelope.
  // A person's run that moved keeps the chain going too (see
  // runtime/background.ts): a closed tab must not park it until the next
  // hourly tick. Only research work is charged to the daily envelope.
  const { chained, charge } = chainDecision({
    chain,
    maxChain: MAX_CHAIN,
    // Waiting for a person's parked stage keeps the chain too: the stage is
    // claimable soon, and nobody else may be driving the run.
    productMoved: productMoved + (waitedForRetry ? 1 : 0),
    foundry:
      Boolean(foundry?.continueChain) &&
      (claimed > 0 || (foundry?.step?.progressed ?? 0) > 0),
    pulse: Boolean(pulse?.continueChain),
    rsi: Boolean(rsi?.continueChain),
  });
  if (chained)
    after(async () => {
      const { chargeChainedTick } =
        await import("@/lib/intelligence/production/runner");
      const { triggerTick } =
        await import("@/lib/intelligence/production/operator");
      if (charge) await chargeChainedTick().catch(() => undefined);
      await triggerTick(chain + 1);
    });

  // Counts only. The response carries no objective, no output and no tenant
  // identifier, because whoever holds the scheduler secret is not thereby
  // entitled to read anyone's work.
  return Response.json(
    {
      runs: touched.size,
      claimed,
      completed,
      failed,
      automationsStarted: automationsStarted.length,
      routinesArmed,
      recovered: recovered.length,
      failedClosed: closedFailed.length,
      abandonedClosed: abandoned.length,
      cancellationsSettled: cancelled.length,
      workspacesReleased: workspacesReleased.length,
      retention,
      resealed,
      providerCredit: credit
        ? {
            checked: credit.checked,
            low: credit.low,
            daysLeft:
              credit.daysLeft === null ? null : Math.floor(credit.daysLeft),
            notified: credit.notified,
            mailed: credit.mailed,
          }
        : { checked: false },
      unoRouterCredit: unoCredit
        ? {
            checked: unoCredit.checked,
            low: unoCredit.low,
            daysLeft:
              unoCredit.daysLeft === null
                ? null
                : Math.floor(unoCredit.daysLeft),
            notified: unoCredit.notified,
            mailed: unoCredit.mailed,
          }
        : { checked: false },
      foundry: foundry
        ? {
            ran: foundry.ran,
            phase: foundry.step?.phase ?? null,
            waiting: foundry.reason,
            chained,
          }
        : { ran: false, phase: null, waiting: "error", chained: false },
      pulse: pulse
        ? {
            ran: pulse.ran,
            cycleId: pulse.cycleId,
            tasksRun: pulse.tasksRun,
            completedCycle: pulse.completedCycle,
            regressions: pulse.regressions.length,
            waiting: pulse.reason,
            chained: pulse.continueChain,
          }
        : {
            ran: false,
            cycleId: null,
            tasksRun: 0,
            completedCycle: false,
            regressions: 0,
            waiting: "error",
            chained: false,
          },
      rsi: rsi
        ? {
            ran: rsi.ran,
            cycleId: rsi.cycleId,
            phases: rsi.phasesRun.length,
            completedCycle: rsi.completedCycle,
            waiting: rsi.reason,
            chained: rsi.continueChain,
          }
        : {
            ran: false,
            cycleId: null,
            phases: 0,
            completedCycle: false,
            waiting: "error",
            chained: false,
          },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request) {
  return tick(request);
}

// Vercel Cron only issues GET. The handler is identical and just as closed:
// the same secret gates both verbs.
export async function GET(request: Request) {
  return tick(request);
}
