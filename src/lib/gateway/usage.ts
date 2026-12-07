import "server-only";
import { queryAs } from "@/lib/db/client";
import type { ProductIdentity } from "@/lib/auth/bootstrap";
import { callCostUsd, promptCacheSavedUsd } from "./cost";
import type { GatewayModel } from "./models";
import { touchOwnKey } from "@/lib/byok/store";
import { isOwnProviderId } from "./providers";
import type { GatewayUsage } from "./stream";

// Every gateway call is one osirus.model_calls row without a run. The
// billing windows count such rows by request_metadata.userId, so chat
// spends the same 5-hour and weekly budgets as a run.

export { callCostUsd, estimateTokens } from "./cost";

export async function recordGatewayCall(input: {
  identity: ProductIdentity;
  model: GatewayModel;
  surface: string;
  sessionId: string | null;
  status: "completed" | "failed" | "cancelled";
  usage: GatewayUsage;
  latencyMs: number;
  errorCode?: string | null;
  cached?: boolean;
}) {
  // A person's own key (bring your own key): the provider bills them, so
  // nothing counts against their Osirus quota.
  const ownKey = isOwnProviderId(input.model.provider);
  // Only a call that produced an answer counts against the person's windows.
  // A failed or cancelled attempt -- a model that refused (no credit, a
  // plan-gated model, an outage), a stream that broke before the first word,
  // a run the person stopped -- produced nothing and must not spend their
  // budget: production 2026-12-04, a GPT 6 call on the Ultra plan failed and
  // the failed request still consumed the whole quota. The failure itself is
  // recorded (status, error_code) for diagnostics; only its cost is zero.
  // Review 2026-12-06: what was produced is charged, whatever ended the call.
  // A stopped answer the person already read (and the provider billed) was
  // free under "completed only" -- start a long answer, stop it just before
  // its end, keep the text. Nothing produced still costs nothing.
  const produced =
    input.status === "completed" || (input.usage.outputTokens ?? 0) > 0;
  const charged = produced && !input.cached && !ownKey;
  const cost = charged ? callCostUsd(input.model, input.usage) : 0;
  // For the owner's overview: what an answer from the cache saved (the
  // usage of a hit is the estimate of the call it avoided), and what the
  // provider's prompt cache took off the input price.
  const savedUsd =
    input.cached && !ownKey && !input.model.free
      ? callCostUsd(input.model, input.usage)
      : 0;
  const promptSavedUsd =
    input.cached || ownKey ? 0 : promptCacheSavedUsd(input.model, input.usage);
  await queryAs(
    input.identity.userId,
    `insert into osirus.model_calls
       (organization_id, workspace_id, run_id, stage_id, provider, model,
        logical_role, status, request_metadata, response_metadata,
        input_tokens, output_tokens, estimated_cost_usd, latency_ms,
        error_code, completed_at)
     values ($1::uuid, $2::uuid, null, null, $3, $4, 'CHAT', $5,
             $6::jsonb, $7::jsonb, $8, $9, $10, $11, $12, now())`,
    [
      input.identity.organizationId,
      input.identity.workspaceId,
      input.model.provider,
      input.model.ref,
      input.status,
      JSON.stringify({
        userId: input.identity.userId,
        surface: input.surface,
        sessionId: input.sessionId,
        gateway: true,
      }),
      JSON.stringify({
        cached: Boolean(input.cached),
        ownKey,
        cachedInputTokens: input.cached
          ? 0
          : (input.usage.cachedInputTokens ?? 0),
        providerCostUsd: input.usage.costUsd ?? null,
        savedUsd: Math.round(savedUsd * 1e6) / 1e6,
        promptCacheSavedUsd: Math.round(promptSavedUsd * 1e6) / 1e6,
      }),
      input.usage.inputTokens ?? null,
      input.usage.outputTokens ?? null,
      cost,
      Math.round(input.latencyMs),
      input.errorCode ?? null,
    ],
  );
  if (ownKey && input.status === "completed")
    await touchOwnKey(
      input.identity,
      input.model.provider as Parameters<typeof touchOwnKey>[1],
    );
}
