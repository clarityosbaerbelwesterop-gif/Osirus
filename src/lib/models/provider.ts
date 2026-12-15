// THINKING is the structured task-analysis role. It is separate from STRONG
// because analysis is asked for as schema-validated JSON, not prose, and may
// be pointed at a different model without changing how answers are written.
export type ModelRole =
  "FAST" | "STRONG" | "THINKING" | "CODING" | "RESEARCH" | "MATH" | "VERIFY";

export type Usage = {
  inputTokens?: number;
  outputTokens?: number;
  cost?: number;
};

/**
 * M48: sampling a strategy may evolve. Sent only when set; absent means the
 * provider's defaults, exactly as before.
 */
export type Sampling = { temperature?: number; topP?: number };

export type ModelStreamEvent =
  { type: "delta"; text: string } | { type: "usage"; usage: Usage };

export interface ModelProvider {
  stream(input: {
    requestId: string;
    role: ModelRole;
    messages: unknown[];
    signal?: AbortSignal;
    sampling?: Sampling;
  }): AsyncIterable<ModelStreamEvent>;
  complete(input: {
    requestId: string;
    role: ModelRole;
    messages: unknown[];
    signal?: AbortSignal;
    sampling?: Sampling;
  }): Promise<{ text: string; usage: Usage }>;
  structured<T>(input: {
    requestId: string;
    role: ModelRole;
    messages: unknown[];
    validate: (value: unknown) => T;
    signal?: AbortSignal;
    sampling?: Sampling;
  }): Promise<{ value: T; usage: Usage }>;
  /** The configured model identifier for a role. */
  modelId(role: ModelRole): string;
  /**
   * The models a role's calls go to, in order (its model, then the
   * fallbacks), without taking a turn. Code's agent engine gets this chain
   * in its relay grant (engine/relay-token.ts). Absent where a provider has
   * no listed models to fall back on.
   */
  modelChain?(role: ModelRole): Promise<string[]>;
  /**
   * M49: the model that actually served a request (the free pool may pick a
   * different verified free model than modelId() predicted).
   */
  servedModel?(requestId: string): string | undefined;
  capabilities(): Promise<Record<string, unknown>>;
  healthCheck(): Promise<boolean>;
  cancel(id: string): Promise<void>;
  normalizeUsage(raw: unknown): Usage;
  normalizeError(error: unknown): Error;
}

/**
 * A provider refusal that says nothing about the work: a rate limit, an
 * outage, no credit, a rejected or missing credential. Such an error must end
 * the step honestly -- never be retried as if the model had answered badly,
 * and never be counted against the strategy that happened to be running.
 * Recognised by shape so callers need not import a concrete provider.
 */
export type ProviderRefusal = {
  code: string;
  /** Worth trying again later (rate limit, outage), not a config problem. */
  transient: boolean;
  retryAfterMs: number | null;
};

// capacity_deferred (M49): the capacity scheduler held a P2-P4 caller back
// so user requests keep the scarce free capacity. It clears on its own.
//
// timeout (2026-12-04): a model request that outlives the provider's own
// request timeout is a provider-side condition, not a verdict about the
// work. Left out, the agent loop counted each timed-out call as an unusable
// model reply, so a run on a large model (Ultra/GPT-6) whose calls need
// longer than the 90 s request timeout aborted as "consecutive failures"
// after ~9 minutes and the work done up to that point was lost. Treated as
// transient, the stage is parked with a retry-after and the run continues in
// the background from its last checkpoint.
const TRANSIENT_REFUSALS = new Set([
  "rate_limited",
  "provider_unavailable",
  "capacity_deferred",
  "timeout",
  // Billing: the user's 5-hour or weekly budget is spent; it refills itself.
  "quota_exhausted",
]);
const PERMANENT_REFUSALS = new Set([
  "insufficient_credit",
  "credential_rejected",
  "provider_not_configured",
  "model_not_configured",
  // Billing: no active subscription (and no free plan).
  "subscription_required",
  // Billing: the free plan's model lock (model or sub-agent count).
  "model_not_in_plan",
  "subagent_limit",
]);

export function providerRefusalOf(error: unknown): ProviderRefusal | null {
  if (!error || typeof error !== "object") return null;
  const { name, code, retryAfterMs } = error as {
    name?: unknown;
    code?: unknown;
    retryAfterMs?: unknown;
  };
  if (name !== "ProviderError" || typeof code !== "string") return null;
  if (!TRANSIENT_REFUSALS.has(code) && !PERMANENT_REFUSALS.has(code))
    return null;
  return {
    code,
    transient: TRANSIENT_REFUSALS.has(code),
    retryAfterMs:
      typeof retryAfterMs === "number" && retryAfterMs > 0
        ? retryAfterMs
        : null,
  };
}

/** How long a stage parks after a transient refusal: 1 min to 6 h. */
export function refusalDelaySeconds(refusal: ProviderRefusal) {
  const seconds = Math.ceil((refusal.retryAfterMs ?? 60_000) / 1000);
  return Math.min(6 * 60 * 60, Math.max(60, seconds));
}
