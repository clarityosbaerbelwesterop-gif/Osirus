import { callCostUsd } from "@/lib/gateway/cost";
import {
  coolingDown,
  hideModel,
  noteCredentialRejected,
  noteModelResult,
  noteNoCredit,
  noteLimits,
  noteRateLimit,
  resolveGatewayModel,
  type GatewayModel,
} from "@/lib/gateway/models";
import {
  isOwnProviderId,
  parseModelRef,
  providerById,
  type ProviderSpec,
} from "@/lib/gateway/providers";
import { FALLBACK_CODES, failsWholeService } from "@/lib/gateway/routing";
import {
  noChannel,
  normalizeGatewayUsage,
  withChannelCost,
  type GatewayUsage,
} from "@/lib/gateway/stream";
import { unoRouterMayCarry } from "@/lib/models/catalog";
import {
  attemptsFor,
  nextAttempt,
  type Channel,
} from "@/lib/models/unorouter-channels";
import { currentRef } from "@/lib/gateway/model-source";
import { keysReady } from "@/lib/gateway/platform-key-store";
import { channelHeader, channelsFor } from "@/lib/gateway/unorouter-lanes";
import {
  classifyFailure,
  keyFailoverAllowed,
  ProviderError,
} from "@/lib/models/unorouter";
import { scrubEngineText } from "./brand";

export { scrubEngineText };
import type { RelayGrant } from "./relay-token";

// The OpenAI-compatible endpoint a Code run's agent engine calls for every
// model turn (route: /api/relay/v1/chat/completions). The engine needs what
// the runtime's own text stream does not carry -- tool definitions and
// streamed tool calls -- so the request passes through nearly as sent: the
// relay picks the model from the run's grant, holds the provider keys, falls
// back on refusals the way every other path does, and records what each
// call cost against the run.

/** One model call as the relay recorded it. */
export type RelayCallRecord = {
  ref: string;
  model: GatewayModel | null;
  status: "completed" | "failed" | "cancelled";
  usage: GatewayUsage;
  costUsd: number;
  latencyMs: number;
  errorCode: string | null;
};

export type RelayDeps = {
  fetchImpl?: typeof fetch;
  /** Writes one call to the run's model calls (never throws to the caller). */
  record: (call: RelayCallRecord) => Promise<void>;
  now?: () => number;
};

// Fields of an OpenAI chat request the relay forwards; anything else the
// engine adds stays here.
const FORWARDED = [
  "messages",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "temperature",
  "top_p",
  "max_tokens",
  "max_completion_tokens",
  "stop",
  "response_format",
  "reasoning_effort",
  "seed",
] as const;

type ChatMessage = { role?: unknown; content?: unknown };

function scrubContent(content: unknown): unknown {
  if (typeof content === "string") return scrubEngineText(content);
  if (Array.isArray(content))
    return content.map((part) =>
      part &&
      typeof part === "object" &&
      typeof (part as { text?: unknown }).text === "string"
        ? {
            ...part,
            text: scrubEngineText((part as { text: string }).text),
          }
        : part,
    );
  return content;
}

/**
 * The request a provider gets: the forwarded fields, with the engine's
 * system texts and tool definitions scrubbed. What the person and the tools
 * said (user, assistant and tool messages) is passed on unchanged.
 */
export function upstreamRequest(
  body: Record<string, unknown>,
  provider: ProviderSpec,
  model: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of FORWARDED)
    if (body[key] !== undefined) out[key] = body[key];
  if (Array.isArray(out.messages))
    out.messages = (out.messages as ChatMessage[]).map((message) =>
      message && message.role === "system"
        ? { ...message, content: scrubContent(message.content) }
        : message,
    );
  if (out.tools !== undefined)
    out.tools = JSON.parse(scrubEngineText(JSON.stringify(out.tools)));
  const stream = body.stream === true;
  return {
    ...out,
    model,
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    // GDPR: OpenRouter may only route to endpoints that neither store nor
    // train on prompts (as gateway/stream.ts).
    ...(provider.id === "openrouter"
      ? { provider: { data_collection: "deny" }, usage: { include: true } }
      : {}),
  };
}

// A model that refused tool definitions is not offered them again for a
// while: the engine cannot work without them.
const NO_TOOLS_MS = 6 * 60 * 60 * 1000;
const noTools = new Map<string, number>();

export function refusesTools(ref: string, now = Date.now()) {
  const until = noTools.get(ref);
  if (until === undefined) return false;
  if (until > now) return true;
  noTools.delete(ref);
  return false;
}

export function resetRelayState() {
  noTools.clear();
}

function toolsRefused(status: number | undefined, message: string) {
  return (
    (status === 400 || status === 404 || status === 422) &&
    /\b(tools?|function[ _-]?call(ing)?|tool[ _-]?choice)\b/i.test(message) &&
    /(not |un)support|does not|doesn't|invalid|unknown|unrecognized/i.test(
      message,
    )
  );
}

/**
 * The run's models to ask, in order: its chain from the grant, without the
 * ones that cannot be asked now (no key here, no consent, no tools), and a
 * model inside its rate-limit wait behind the ready ones.
 */
export function relayCandidates(
  grant: RelayGrant,
  wantsTools: boolean,
  now = Date.now(),
) {
  const chain = [...new Set(grant.chain.map(currentRef))];
  const usable = chain.filter((ref) => {
    const parsed = parseModelRef(ref);
    if (!parsed) return false;
    // A model on the person's own key is asked only where the route put
    // that key at hand (withOwnProviders); the relay itself holds none.
    if (!providerById(parsed.provider)) return false;
    if (parsed.provider === "unorouter" && !unoRouterMayCarry(parsed.model))
      return false;
    return !(wantsTools && refusesTools(ref, now));
  });
  return [
    ...usable.filter((ref) => !coolingDown(ref, now)),
    ...usable.filter((ref) => coolingDown(ref, now)),
  ];
}

export async function openUpstream(
  provider: ProviderSpec,
  ref: string,
  payload: string,
  stream: boolean,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
  /** Where a UnoRouter call may go (gateway/unorouter-lanes.ts). */
  channels: readonly Channel[] = [],
): Promise<{ response: Response; channel: Channel | null }> {
  const attempts = attemptsFor(provider.keys, channels);
  let lastError: ProviderError | undefined;
  for (let index = 0; index >= 0 && index < attempts.length;) {
    const { key, channel } = attempts[index];
    let response: Response;
    try {
      response = await fetchImpl(provider.chatUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          Accept: stream ? "text/event-stream" : "application/json",
          ...provider.headers,
          ...channelHeader(channel),
        },
        body: payload,
        signal,
        cache: "no-store",
      });
    } catch (error) {
      if (signal.aborted) throw error;
      lastError = new ProviderError(
        "The model provider could not be reached",
        "provider_unavailable",
        undefined,
        true,
      );
      index = nextAttempt(attempts, index, true);
      continue;
    }
    if (response.ok) {
      noteLimits(ref, response.headers);
      return { response, channel };
    }
    const failure = await classifyFailure(response);
    const next = nextAttempt(attempts, index, failure.status === 401);
    const last = next < 0;
    if (toolsRefused(failure.status, failure.message)) {
      throw new ProviderError(
        failure.message,
        "tools_unsupported",
        failure.status,
      );
    }
    if (failure.code === "model_not_configured") hideModel(ref);
    if (failure.code === "insufficient_credit") {
      // As gateway/stream.ts: a spare key without credit says nothing about
      // the funded one, which was only disturbed.
      if (
        lastError &&
        lastError.code !== "credential_rejected" &&
        key !== attempts[0].key
      )
        throw lastError;
      noteNoCredit(ref);
    }
    if (failure.code === "rate_limited")
      noteRateLimit(ref, failure.retryAfterMs, Date.now(), failure.message);
    if (failure.code === "credential_rejected" && last) {
      // As gateway/stream.ts: a 403 on every key is about the model, a 401
      // about the key.
      if (failure.status === 403) {
        hideModel(ref);
        throw new ProviderError(
          failure.message,
          "model_not_configured",
          403,
          true,
        );
      }
      noteCredentialRejected(provider.id);
    }
    // The non-evasion rule (models/unorouter.ts): another key only for a
    // rejected key or a provider-side failure, never for a rate limit.
    if (!keyFailoverAllowed(failure) || last) throw failure;
    lastError = failure;
    index = next;
  }
  throw (
    lastError ??
    new ProviderError(
      "The model provider could not be reached",
      "provider_unavailable",
    )
  );
}

function usageFromFrames(text: string, into: { usage: GatewayUsage }) {
  for (const frame of text.split(/\r?\n\r?\n/)) {
    for (const line of frame.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        const parsed = JSON.parse(data) as { usage?: unknown };
        if (parsed.usage) into.usage = normalizeGatewayUsage(parsed.usage);
      } catch {
        // a frame split across chunks is read with the next one
      }
    }
  }
}

/** Passes the provider's stream through and reads its usage on the way. */
function meteredStream(
  body: ReadableStream<Uint8Array>,
  onEnd: (usage: GatewayUsage, completed: boolean) => void,
  signal: AbortSignal,
) {
  const decoder = new TextDecoder();
  const seen = { usage: {} as GatewayUsage };
  let buffer = "";
  let ended = false;
  const end = (completed: boolean) => {
    if (ended) return;
    ended = true;
    if (buffer) usageFromFrames(buffer, seen);
    onEnd(seen.usage, completed);
  };
  signal.addEventListener("abort", () => end(false), { once: true });
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        buffer += decoder.decode(chunk, { stream: true });
        const cut = buffer.lastIndexOf("\n\n");
        if (cut >= 0) {
          usageFromFrames(buffer.slice(0, cut), seen);
          buffer = buffer.slice(cut + 2);
        }
      },
      flush() {
        end(true);
      },
    }),
  );
}

function openAiError(
  status: number,
  code: string,
  message: string,
  retryAfterMs?: number,
) {
  return Response.json(
    { error: { message, type: "osirus_relay_error", code } },
    {
      status,
      headers: retryAfterMs
        ? { "Retry-After": String(Math.max(1, Math.ceil(retryAfterMs / 1000))) }
        : undefined,
    },
  );
}

function codeOf(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "provider_error";
}

/**
 * One engine call: the grant's models in turn until one answers. Returns the
 * provider's stream (or JSON) as the engine expects it, or an OpenAI-style
 * error the engine's own retry reads (429 with Retry-After when every model
 * was only busy).
 */
export async function relayChat(
  grant: RelayGrant,
  body: Record<string, unknown>,
  signal: AbortSignal,
  deps: RelayDeps,
): Promise<Response> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  await keysReady();
  const now = deps.now ?? Date.now;
  if (!Array.isArray(body.messages) || body.messages.length === 0)
    return openAiError(400, "invalid_request", "messages are required");
  const wantsTools = Array.isArray(body.tools) && body.tools.length > 0;
  const stream = body.stream === true;
  const candidates = relayCandidates(grant, wantsTools, now());
  const skipped = new Set<string>();
  const failures: ProviderError[] = [];
  for (const ref of candidates) {
    const parsed = parseModelRef(ref);
    const provider = parsed ? providerById(parsed.provider) : null;
    if (!parsed || !provider || skipped.has(provider.id)) continue;
    if (signal.aborted) break;
    const started = now();
    const model = await resolveGatewayModel(ref, {
      fetchImpl: deps.fetchImpl,
    }).catch(() => null);
    let channel: Channel | null = null;
    const record = (
      status: RelayCallRecord["status"],
      reported: GatewayUsage,
      errorCode: string | null,
    ) => {
      const usage = withChannelCost(reported, parsed.model, channel);
      return deps
        .record({
          ref,
          model,
          status,
          usage,
          // The person's own key: their provider bills them, Osirus nothing.
          costUsd: isOwnProviderId(provider.id)
            ? 0
            : model
              ? callCostUsd(model, usage)
              : (usage.costUsd ?? 0),
          latencyMs: now() - started,
          errorCode,
        })
        .catch(() => undefined);
    };
    let response: Response;
    try {
      const channels = await channelsFor(
        provider,
        parsed.model,
        deps.fetchImpl,
      );
      if (channels?.length === 0) throw noChannel(provider, parsed.model);
      ({ response, channel } = await openUpstream(
        provider,
        ref,
        JSON.stringify(upstreamRequest(body, provider, parsed.model)),
        stream,
        signal,
        fetchImpl,
        channels ?? [],
      ));
    } catch (error) {
      if (signal.aborted) break;
      const code = codeOf(error);
      const failure =
        error instanceof ProviderError
          ? error
          : new ProviderError("The model call failed", code);
      failures.push(failure);
      noteModelResult(ref, { ok: false, firstTokenMs: 0 });
      if (code === "tools_unsupported") {
        noTools.set(ref, now() + NO_TOOLS_MS);
        continue;
      }
      if (failsWholeService(code, ref)) skipped.add(provider.id);
      if (!FALLBACK_CODES.has(code)) break;
      continue;
    }
    noteModelResult(ref, { ok: true, firstTokenMs: now() - started });
    if (!stream) {
      const text = await response.text();
      let usage: GatewayUsage = {};
      try {
        usage = normalizeGatewayUsage(
          (JSON.parse(text) as { usage?: unknown }).usage,
        );
      } catch {
        // not JSON: passed on as it came
      }
      await record("completed", usage, null);
      return new Response(text, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (!response.body)
      return openAiError(502, "invalid_stream", "The model sent no stream");
    const piped = meteredStream(
      response.body,
      (usage, completed) => {
        void record(
          completed ? "completed" : "cancelled",
          usage,
          completed ? null : "cancelled",
        );
      },
      signal,
    );
    return new Response(piped, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  }
  if (signal.aborted)
    return openAiError(499, "cancelled", "The request was cancelled");
  // Every model was only busy: a 429 with the shortest wait, which the
  // engine's own retry honours.
  const limited = failures.filter((error) => error.code === "rate_limited");
  if (limited.length && limited.length === failures.length) {
    const waits = limited
      .map((error) => error.retryAfterMs)
      .filter((wait): wait is number => typeof wait === "number");
    return openAiError(
      429,
      "rate_limited",
      "Every model of this run is busy; retry shortly.",
      waits.length ? Math.min(...waits) : 10_000,
    );
  }
  const last = failures.at(-1);
  if (!last)
    return openAiError(
      503,
      "no_model",
      "No model of this run can be asked right now.",
    );
  const status =
    last.code === "rate_limited"
      ? 429
      : last.status && last.status >= 400 && last.status < 600
        ? last.status
        : 502;
  return openAiError(status, last.code, "The model call failed.");
}
