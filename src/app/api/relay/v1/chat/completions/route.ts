import { relayChat, type RelayCallRecord } from "@/lib/engine/relay";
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
}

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
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return refused(400, "invalid_request", "The body is not JSON.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return refused(400, "invalid_request", "The body must be an object.");
  return relayChat(grant, body as Record<string, unknown>, request.signal, {
    record: (call) => recordCall(repository, grant, call),
  });
}
