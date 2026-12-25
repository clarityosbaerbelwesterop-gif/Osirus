import { currentServerKeys } from "@/lib/gateway/platform-key-store";
import "server-only";
import { z } from "zod";
import type { ProductIdentity } from "@/lib/auth/bootstrap";
import { quotaEnforced } from "@/lib/billing/enforce";
import { quotaMessageDe, serializeQuota } from "@/lib/billing/quota";
import { COMPUTER_REPOSITORY } from "@/lib/coding/computer-project";
import { DEMO_REPOSITORY } from "@/lib/coding/demo-project";
import { parseCodingPermission } from "@/lib/coding/intent";
import { env, unoRouterOnly } from "@/lib/env";
import { onlyOwnKeysLeft, ownKeysOf } from "@/lib/byok/carry-on";
import { modelAccessFor, modelAllowed } from "@/lib/gateway/access";
import { automaticPick } from "@/lib/gateway/auto-pick";
import {
  codeModeOfPublicId,
  isCodeStandard,
  resolveCodeMode,
  type ResolvedCodeMode,
} from "@/lib/gateway/code-modes";
import { measuredModelStats } from "@/lib/gateway/measured-store";
import {
  freePlanPaid,
  listGatewayModels,
  resolveModelSelection,
} from "@/lib/gateway/models";
import { currentRef } from "@/lib/gateway/model-source";
import { isGatewayRef, isOwnProviderId } from "@/lib/gateway/providers";
import { isAllowedProductModel } from "@/lib/models/allowlist";
import { listKeyModels, listNvidiaTopModels } from "@/lib/models/key-models";
import {
  codingToolsNeeded,
  routeCodingEffort,
  taskForEffort,
} from "@/lib/product/effort-router";
import { parseEffort } from "@/lib/product/surfaces";
import { publicRuntimeErrorMessage } from "@/lib/runtime/errors";
import { prepareRuntimeRun } from "@/lib/runtime/executor";
import { routeCapabilities } from "@/lib/runtime/router";
import {
  enforceRateLimit,
  RateLimitError,
  RateLimitUnavailableError,
} from "@/lib/security/rate-limit";

// Starting a person's run: every check the browser's start (POST
// /api/runtime) makes, in one place, so another entry -- the MCP server's
// start_code_task -- cannot skip one: retired surfaces, rate limit, plan and
// quota, the model (pinned within the plan), Code's effort, the repository
// grant, then the run itself. The caller decides how the run is driven
// (streamed to the browser, or in the background).

export const runtimeStartSchema = z.object({
  objective: z.string().trim().min(1).max(100_000),
  requestId: z.string().uuid(),
  sessionId: z.string().uuid().nullable().optional(),
  regenerate: z.boolean().optional().default(false),
  attachmentIds: z.array(z.string().uuid()).max(8).optional(),
  mode: z.enum(["auto", "research", "coding", "reasoning", "agent"]).optional(),
  surface: z.enum(["ai", "agent", "bot", "coding"]).optional(),
  modelId: z.string().trim().min(1).max(200).optional(),
  coding: z
    .object({
      repository: z.string().trim().max(300),
      branch: z.string().trim().min(1).max(100),
      effort: z
        .enum(["leicht", "mittel", "hoch", "super", "ultra"])
        .nullable()
        .optional(),
      effortChosen: z.boolean().optional(),
      permission: z.enum(["ask", "accept-edits", "autonomous"]).optional(),
      model: z.string().trim().min(1).max(200).optional(),
    })
    .optional(),
});

export type RuntimeStartInput = z.infer<typeof runtimeStartSchema>;

export type StartRefusal = {
  ok: false;
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
};

export type StartedRun = {
  ok: true;
  runId: string;
  sessionId: string;
  /** False when the request id was already used: nothing new was started. */
  created: boolean;
  capabilities: ReturnType<typeof routeCapabilities>;
  attachments: Array<{ id: string; kind: string }>;
  pinnedModel?: string;
  /** The platform picked the model: the run routes around failing ones. */
  modelAuto: boolean;
  /** Code's mode (code-modes.ts): each role on its own models. */
  codeMode?: ResolvedCodeMode;
  modelFallback: "unavailable" | "not_in_plan" | "own_key" | null;
};

function refuse(
  body: Record<string, unknown>,
  init: { status: number; headers?: Record<string, string> },
): StartRefusal {
  return {
    ok: false,
    status: init.status,
    body,
    ...(init.headers ? { headers: init.headers } : {}),
  };
}

export async function startProductRun(input: {
  identity: ProductIdentity;
  user: { email: string | null; emailVerified?: boolean };
  data: RuntimeStartInput;
}): Promise<StartRefusal | StartedRun> {
  const { identity, data } = input;
  // The Rouge Agent left the product (owner's decision 2026-11-30): its
  // surface takes no new task and no new turn, on any plan. Past tasks stay
  // readable. Automations start their runs on the server and are not
  // affected.
  if (data.surface === "agent") {
    return refuse(
      {
        error: "surface_retired",
        message: publicRuntimeErrorMessage({ code: "surface_retired" }),
      },
      { status: 410 },
    );
  }

  try {
    await enforceRateLimit({
      subject: `user:${identity.userId}`,
      route: "runtime.create",
      limit: 12,
    });
  } catch (error) {
    if (error instanceof RateLimitError) {
      return refuse({ error: "rate_limited" }, { status: 429 });
    }
    if (error instanceof RateLimitUnavailableError) {
      return refuse({ error: "service_unavailable" }, { status: 503 });
    }
    throw error;
  }
  // Billing: refuse up front when the user has no plan or a spent window,
  // telling them when it refills. The model calls are guarded again inside.
  // Owner emails (OSIRUS_OWNER_EMAILS) run on the operator's keys unmetered.
  const access = await modelAccessFor({
    userId: identity.userId,
    email: input.user.email,
    emailVerified: input.user.emailVerified,
  });
  // With the plan's budget used up the person's own keys (bring your own
  // key, paid plans) still carry a run: their provider bills it. The run is
  // pinned to a model they reach, and to nothing else.
  const spent = onlyOwnKeysLeft(access);
  const ownModels = spent
    ? (await ownKeysOf(identity, access)).ownModels
    : null;
  if (quotaEnforced() && access.quota) {
    const quota = access.quota;
    if (!quota.allowed && !ownModels?.length) {
      const noPlan = quota.reason === "no_subscription";
      return refuse(
        {
          error: noPlan ? "subscription_required" : "quota_exhausted",
          // With the time it is back, like the chat.
          message: noPlan
            ? publicRuntimeErrorMessage({ code: "subscription_required" })
            : quotaMessageDe(quota),
          quota: serializeQuota(quota),
        },
        {
          status: noPlan ? 402 : 429,
          headers: noPlan
            ? undefined
            : { "Retry-After": String(Math.ceil(quota.retryAfterMs / 1000)) },
        },
      );
    }
  }
  let pinnedModel: string | undefined;
  let modelAuto = false;
  let codeMode: ResolvedCodeMode | undefined;
  let modelFallback: "unavailable" | "not_in_plan" | "own_key" | null = null;
  const named = data.coding?.model ?? data.modelId ?? "";
  // Osirus Standard (Code's picker) names no model: the run gets the plan's
  // strongest coding model for the whole run, never a mode's team.
  const standard = isCodeStandard(named);
  // A bare catalog id or another service's model runs on today's source.
  const requestedModel = standard
    ? ""
    : named && !named.startsWith("m_")
      ? currentRef(named)
      : named;
  if (
    requestedModel &&
    (requestedModel.startsWith("m_") || isGatewayRef(requestedModel))
  ) {
    // A model picked in Code (public id) or named by server code (reference).
    // One that is gone (hidden after a failure, stale browser list) or not
    // in the plan (stale list after a downgrade) does not stop the start:
    // the run takes the automatic choice within the plan, and the response
    // says so (X-Osirus-Model-Fallback), so the page can refresh its list.
    // Production 2026-11: a refused pick left Code unable to start at all.
    // The person's own-key models (bring your own key, paid plans) are
    // picked like the others and run on their key (byok/store.ts).
    // A mode chosen in Code's picker (code-modes.ts) runs while its plan
    // includes it and its models are available; else the same fallback.
    const mode = codeModeOfPublicId(requestedModel);
    if (mode) {
      // A mode's team is made of Osirus' models.
      const listing =
        data.surface === "coding" && !spent
          ? await listGatewayModels().catch(() => null)
          : null;
      const resolved = listing
        ? resolveCodeMode(
            mode,
            listing.models.filter((model) => modelAllowed(model, access)),
            await measuredModelStats(),
            access,
          )
        : null;
      if (resolved) {
        pinnedModel = resolved.pin;
        codeMode = resolved;
        modelAuto = true;
      } else modelFallback = spent ? "own_key" : "unavailable";
    } else {
      const model = await resolveModelSelection(requestedModel, {
        own: ownModels ?? (await ownKeysOf(identity, access)).ownModels,
      });
      if (spent && model && !isOwnProviderId(model.provider))
        modelFallback = "own_key";
      else if (model && modelAllowed(model, access)) pinnedModel = model.ref;
      else modelFallback = model ? "not_in_plan" : "unavailable";
    }
  } else if (requestedModel && spent) {
    modelFallback = "own_key";
  } else if (requestedModel) {
    const requested = requestedModel;
    if (!isAllowedProductModel(requested)) {
      return refuse(
        {
          error: "model_not_allowed",
          message: "Dieses Modell wird nicht angeboten.",
        },
        { status: 400 },
      );
    }
    const modelId = requested;
    const [nvidia, keyModels] = await Promise.all([
      listNvidiaTopModels(),
      listKeyModels({
        baseUrl: env.UNOROUTER_BASE_URL,
        keys: await currentServerKeys(),
      }),
    ]);
    const allowed = [
      ...(nvidia.availability === "ready" ? nvidia.models : []),
      ...(keyModels.availability === "ready" ? keyModels.models : []),
    ];
    if (!allowed.some((model) => model.id === modelId)) {
      return refuse(
        {
          error: "model_unavailable",
          message:
            "Dieses Modell ist gerade nicht verfügbar. Bitte ein anderes wählen.",
        },
        { status: 503 },
      );
    }
    pinnedModel = modelId;
  }
  // A request that names no surface is a plain run, not an agent task (the
  // runtime's own default, kept for automations).
  const surface = data.surface ?? "ai";
  // Code always pins a listed model. A pick the list no longer has (hidden
  // after a 404, a stale id) must do the same on Agents: leaving the pin
  // empty sends the run to the legacy router, which failed the free-plan
  // journey in 11s with stage_failed (2026-12-04, "Claude Haiku 5.5",
  // fallback unavailable). A run that named no model keeps that router.
  if (
    !pinnedModel &&
    (surface === "coding" || modelFallback || spent || unoRouterOnly())
  ) {
    // Code defaults to the strongest coding model of the plan, one model
    // for the whole run, or on a paid plan to the hybrid mode below.
    const listing = ownModels
      ? { models: ownModels }
      : await listGatewayModels().catch(() => null);
    // What production measured for agent decisions (latency, failures):
    // a model that is slow or failing steps back, even among verified ones.
    const measured = listing ? await measuredModelStats() : null;
    // Code on a paid plan: GPT-6 Astra plans and reviews, GPT-6.1 Sol
    // carries out the steps (owner's decision 2026-12-08). Only while Sol's
    // service can pay; else one model, as before. Without
    // Astra the strongest model with credit plans. The plan decides: the
    // free plan includes neither.
    const hybrid =
      listing && measured && surface === "coding" && !standard && !spent
        ? resolveCodeMode(
            "hybrid",
            listing.models.filter((model) => modelAllowed(model, access)),
            measured,
            access,
          )
        : null;
    if (hybrid) {
      pinnedModel = hybrid.pin;
      codeMode = hybrid;
      modelAuto = true;
    } else if (listing && measured) {
      const inPlan = listing.models.filter((model) =>
        modelAllowed(model, access),
      );
      // The free plan pays for its small model only, never for the larger
      // ones it may name.
      const small = access.freeOnly ? freePlanPaid(inPlan) : null;
      const allowed = inPlan.filter(
        (model) =>
          model.provider !== "unorouter" ||
          // Its free models answer once a minute: too few for a run.
          (!model.free && (!small || small.includes(model))),
      );
      const tier = "top";
      const pool = allowed.length ? allowed : inPlan;
      const best = automaticPick(pool, measured, {
        coding: surface === "coding",
      });
      if (best) {
        pinnedModel = best.ref;
        // "Auto" routes around a slow model and cuts it off for that. On
        // the person's own key there is no other model to turn to.
        modelAuto = !spent;
        if (spent) modelFallback = "own_key";
        // Operator log: which model the run got and what was measured for it.
        const stat = measured.get(best.ref);
        console.info(
          JSON.stringify({
            event: "runtime.model_pick",
            surface,
            tier,
            model: best.ref,
            measuredCalls: stat?.calls ?? 0,
            measuredP50Ms: stat ? Math.round(stat.p50Ms) : null,
          }),
        );
      }
    }
  }
  if (codeMode)
    // Operator log: which models the mode's roles got.
    console.info(
      JSON.stringify({
        event: "runtime.model_pick",
        surface,
        tier: codeMode.id,
        model: codeMode.pin,
        roles: codeMode.roles,
      }),
    );
  let coding = data.coding;
  if (surface === "coding" && coding) {
    const chosen = coding.effortChosen ? parseEffort(coding.effort) : null;
    if (coding.effortChosen && !chosen) {
      return refuse(
        {
          error: "invalid_request",
          message: "Wähle Leicht, Mittel, Hoch, Super oder Ultra.",
        },
        { status: 400 },
      );
    }
    const task = taskForEffort(data.objective);
    const routed = routeCodingEffort({
      chosen,
      task,
      toolsNeeded: codingToolsNeeded(task),
    });
    coding = {
      ...coding,
      effort: routed.effort,
      effortChosen: routed.source === "chosen",
    };
  }
  if (surface === "coding" && !data.coding) {
    return refuse(
      {
        error: "coding_selection_required",
        message: "Wähle vor dem Start ein Repository und einen Branch.",
      },
      { status: 400 },
    );
  }
  // The demo project and a cloud agent's own computer need no GitHub: there
  // is no grant to check.
  if (
    surface === "coding" &&
    data.coding &&
    data.coding.repository !== DEMO_REPOSITORY &&
    data.coding.repository !== COMPUTER_REPOSITORY
  ) {
    const { verifyCodingSelection } = await import("@/lib/coding/grant-check");
    const verified = await verifyCodingSelection(identity, {
      repository: data.coding.repository,
      branch: data.coding.branch,
    });
    if (!verified.ok) {
      return refuse(
        { error: "coding_not_started", message: verified.message },
        { status: 409 },
      );
    }
  }
  const capabilities = routeCapabilities(data.objective);
  let prepared;
  try {
    prepared = await prepareRuntimeRun({
      identity,
      objective: data.objective,
      requestId: data.requestId,
      capabilities,
      sessionId: data.sessionId,
      regenerate: data.regenerate,
      mode: surface === "coding" ? "coding" : data.mode,
      surface,
      pinnedModel,
      codeMode,
      coding:
        surface === "coding" && coding && coding.effort
          ? {
              repository: coding.repository,
              branch: coding.branch,
              effort: coding.effort,
              model: coding.model,
              effortChosen: coding.effortChosen === true,
              // Live bug caught before release (2026-12-06): this coerced
              // every value but "accept-edits" to "ask", so "autonomous"
              // was stored as "ask".
              permission: parseCodingPermission(coding.permission),
            }
          : undefined,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "session_surface_mismatch"
    ) {
      return refuse(
        {
          error: "surface_mismatch",
          message: "Diese Unterhaltung gehört zu einem anderen Bereich.",
        },
        { status: 409 },
      );
    }
    return refuse({ error: publicRuntimeErrorMessage(error) }, { status: 400 });
  }

  // Files sent with this message: bound to its session, read by the run
  // through retrieval. Ids outside the caller's workspace simply do not
  // resolve (RLS), so they are dropped rather than trusted.
  let attachments: Array<{ id: string; kind: string }> = [];
  if (data.attachmentIds?.length && prepared.created) {
    const { bindAttachments, listAttachments } =
      await import("@/lib/attachments/store");
    await bindAttachments(
      identity,
      data.attachmentIds,
      prepared.sessionId,
    ).catch(() => undefined);
    attachments = (
      await listAttachments(identity, {
        ids: data.attachmentIds,
      }).catch(() => [])
    ).map((attachment) => ({ id: attachment.id, kind: attachment.kind }));
  }

  return {
    ok: true,
    runId: prepared.runId,
    sessionId: prepared.sessionId,
    created: prepared.created,
    capabilities,
    attachments,
    pinnedModel,
    modelAuto,
    codeMode,
    modelFallback,
  };
}
