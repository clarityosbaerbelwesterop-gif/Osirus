import { quotaEnforced, quotaStatusFor } from "@/lib/billing/enforce";
import { relayChat, type RelayCallRecord } from "@/lib/engine/relay";
import { ownProviderSpecs, touchOwnKey } from "@/lib/byok/store";
import { isOwnerUser } from "@/lib/gateway/owners";
import {
  isOwnProviderId,
  parseModelRef,
  withOwnProviders,
} from "@/lib/gateway/providers";
import { verifyRelayToken, type RelayGrant } from "@/lib/engine/relay-token";
import { RuntimeRepository } from "@/lib/runtime/repository";

// The model endpoint of a Code run's agent engine (lib/engine/relay.ts). It
// answers only a valid grant of a run that is still going.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const SETTLED = new Set(["completed", "failed", "cancelled", "cancelling"]);

function refused(status: number, code: string, message: string) {
  return Response.json(
    { error: { message, type: "osirus_relay_error", code } },
    { status },
  );
}

async function recordCall(
  repository: RuntimeRepository,
  grant: RelayGrant,
  call: RelayCallRecord,
) {
  const id = await repository.createModelCall({
    organizationId: grant.organizationId,
    workspaceId: grant.workspaceId,
    runId: grant.runId,
    stageId: grant.stageId,
    model: call.ref,
    role: "ENGINE",
    requestMetadata: { purpose: "engine", sessionId: grant.sessionId },
  });
  await repository.finishModelCall(id, {
    status: call.status,
    inputTokens: call.usage.inputTokens,
    outputTokens: call.usage.outputTokens,
    cost: call.costUsd,
    latencyMs: call.latencyMs,
    errorCode: call.errorCode,
    responseMetadata: {
      cachedInputTokens: call.usage.cachedInputTokens ?? 0,
    },
  });
  const provider = serviceOfRef(call.ref);
  if (call.status === "completed" && isOwnProviderId(provider))
    await touchOwnKey(
      { userId: grant.userId, workspaceId: grant.workspaceId },
      provider,
    );
}

const serviceOfRef = (ref: string) => parseModelRef(ref)?.provider ?? "";

export async function POST(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const grant = token ? verifyRelayToken(token) : null;
  if (!grant) return refused(401, "invalid_grant", "Invalid or expired key.");
  const repository = new RuntimeRepository(grant.userId);
  const run = await repository.getRun(grant.runId).catch(() => null);
  if (
    !run ||
    run.workspace_id !== grant.workspaceId ||
    run.cancel_requested ||
    SETTLED.has(run.status)
  )
    return refused(403, "run_inactive", "This run is not active.");
  // The engine's calls spend the same 5-hour and weekly budgets as every
  // other call of the person's (billing/enforce.ts). Owners are not
  // metered. A budget that cannot be read refuses (the engine retries a
  // 503), as the runtime's own guard does.
  // A run pinned to the person's own key (bring your own key) is billed by
  // their provider and spends none of their budget here. A run that can
  // still fall back to Osirus's models is metered like any other.
  const ownRefs = grant.chain.filter((ref) =>
    isOwnProviderId(serviceOfRef(ref)),
  );
  const onOwnKeyOnly = ownRefs.length === grant.chain.length;
  if (!onOwnKeyOnly && quotaEnforced() && !(await isOwnerUser(grant.userId))) {
    const status = await quotaStatusFor(grant.userId).catch(() => null);
    if (!status)
      return refused(503, "quota_unknown", "The usage budget is unavailable.");
    if (!status.allowed)
      return refused(
        status.reason === "no_subscription" ? 402 : 429,
        status.reason === "no_subscription"
          ? "subscription_required"
          : "quota_exhausted",
        "The usage budget is spent.",
      );
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return refused(400, "invalid_request", "The body is not JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return refused(400, "invalid_request", "The body must be an object.");
  // The person's keys are opened only for a run that names one, and only
  // for this call: the engine in the sandbox never sees them.
  const own = ownRefs.length
    ? await ownProviderSpecs({
        userId: grant.userId,
        workspaceId: grant.workspaceId,
      }).catch(() => [])
    : [];
  return withOwnProviders(own, () =>
    relayChat(grant, body as Record<string, unknown>, request.signal, {
      record: (call) => recordCall(repository, grant, call),
    }),
  );
}
