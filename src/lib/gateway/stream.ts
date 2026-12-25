import {
  classifyFailure,
  keyFailoverAllowed,
  ProviderError,
} from "@/lib/models/unorouter";
import {
  CONSENT_HIDE_MS,
  hideModel,
  noteCredentialRejected,
  noteNoCredit,
  noteLimits,
  noteRateLimit,
} from "./models";
import { unoRouterMayCarry } from "@/lib/models/catalog";
import {
  attemptsFor,
  nextAttempt,
  type Channel,
} from "@/lib/models/unorouter-channels";
import { callCostUsd } from "./cost";
import { currentRef } from "./model-source";
import { keysReady } from "./platform-key-store";
import { channelHeader, channelsFor } from "./unorouter-lanes";
import {
  longCacheApplies,
  noteLongCacheRefused,
  withCacheBreakpoints,
} from "./prompt-cache";
import {
  formatModelRef,
  parseModelRef,
  providerById,
  type ProviderSpec,
} from "./providers";

// One OpenAI-compatible streaming call through the gateway.
//
// - Key failover only for rejected credentials and provider-side failures;
//   a rate limit or exhausted credit is reported, never evaded with another
//   key (same rule as the UNOROUTER provider).
// - Reasoning arrives as its own events: from delta.reasoning(_content), or
//   from a leading <think>...</think> block in the text.
// - A model the provider does not serve (404) is hidden from the pickers.

export type ChatContentPart =
  | {
      type: "text";
      text: string;
      /** A prompt-cache breakpoint (prompt-cache.ts). */
      cache_control?: { type: "ephemeral"; ttl?: "1h" };
    }
  | { type: "image_url"; image_url: { url: string } };

export type GatewayMessage = {
  role: "system" | "user" | "assistant";
  content: string | ChatContentPart[];
};

export type GatewayUsage = {
  inputTokens?: number;
  outputTokens?: number;
  /** Input tokens the provider read from its prompt cache. */
  cachedInputTokens?: number;
  costUsd?: number;
};

export type GatewayEvent =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "usage"; usage: GatewayUsage };

/** Channels come back within minutes; the model returns to the lists then. */
const NO_CHANNEL_HIDE_MS = 5 * 60 * 1000;

export type StreamOptions = {
  ref: string;
  messages: GatewayMessage[];
  signal?: AbortSignal;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  fetchImpl?: typeof fetch;
  /** Waits for the first byte and between chunks. */
  firstByteTimeoutMs?: number;
  /**
   * Waits for the first text or thought. A service may keep the line open
   * with empty chunks, which end the wait for the first byte.
   */
  firstWordTimeoutMs?: number;
  idleTimeoutMs?: number;
  /**
   * The whole answer, however steadily it streams: a model that keeps
   * sending chunks re-arms the idle watchdog and is otherwise never ended.
   */
  maxAttemptMs?: number;
  /** Keep the cached prompt prefix an hour (Anthropic; see prompt-cache.ts). */
  promptCacheTtl?: "1h";
};

type Delta = {
  content?: string | null;
  reasoning?: string | null;
  reasoning_content?: string | null;
};

type Chunk = {
  choices?: Array<{
    delta?: Delta;
    message?: Delta;
    finish_reason?: string | null;
  }>;
  usage?: Record<string, unknown> | null;
  error?: { message?: string; code?: string | number } | null;
};

function num(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

export function normalizeGatewayUsage(raw: unknown): GatewayUsage {
  if (!raw || typeof raw !== "object") return {};
  const usage = raw as Record<string, unknown>;
  const details =
    usage.prompt_tokens_details &&
    typeof usage.prompt_tokens_details === "object"
      ? (usage.prompt_tokens_details as Record<string, unknown>)
      : {};
  // OpenAI and OpenRouter: prompt_tokens_details.cached_tokens; Anthropic's
  // own shape: cache_read_input_tokens; DeepSeek: prompt_cache_hit_tokens.
  const cachedInputTokens =
    num(details.cached_tokens) ??
    num(usage.cache_read_input_tokens) ??
    num(usage.prompt_cache_hit_tokens);
  return {
    inputTokens: num(usage.prompt_tokens) ?? num(usage.input_tokens),
    outputTokens: num(usage.completion_tokens) ?? num(usage.output_tokens),
    ...(cachedInputTokens ? { cachedInputTokens } : {}),
    costUsd:
      num(usage.cost) ?? num(usage.total_cost) ?? num(usage.charged_cost_usd),
  };
}

/**
 * Splits a leading <think>...</think> block out of streamed text. Only a
 * block at the very start counts, so an answer that talks about the tag
 * is left alone.
 */
export class ThinkSplitter {
  private pending = "";
  private state: "start" | "thinking" | "answer" = "start";

  push(text: string): GatewayEvent[] {
    this.pending += text;
    return this.drain(false);
  }

  flush(): GatewayEvent[] {
    return this.drain(true);
  }

  private drain(final: boolean): GatewayEvent[] {
    const out: GatewayEvent[] = [];
    for (;;) {
      if (this.state === "answer") {
        if (this.pending) out.push({ type: "text", text: this.pending });
        this.pending = "";
        return out;
      }
      if (this.state === "start") {
        const trimmed = this.pending.trimStart();
        if (trimmed.startsWith("<think>")) {
          this.pending = trimmed.slice("<think>".length);
          this.state = "thinking";
          continue;
        }
        if (
          !final &&
          trimmed.length < "<think>".length &&
          "<think>".startsWith(trimmed)
        ) {
          return out;
        }
        this.state = "answer";
        continue;
      }
      // thinking
      const end = this.pending.indexOf("</think>");
      if (end >= 0) {
        const thought = this.pending.slice(0, end);
        if (thought) out.push({ type: "reasoning", text: thought });
        this.pending = this.pending
          .slice(end + "</think>".length)
          .replace(/^\s+/, "");
        this.state = "answer";
        continue;
      }
      if (final) {
        if (this.pending) out.push({ type: "reasoning", text: this.pending });
        this.pending = "";
        return out;
      }
      // Keep a possible partial "</think>" for the next chunk.
      let keep = 0;
      for (let size = Math.min(7, this.pending.length); size > 0; size -= 1) {
        if ("</think>".startsWith(this.pending.slice(-size))) {
          keep = size;
          break;
        }
      }
      const emit = this.pending.slice(0, this.pending.length - keep);
      if (emit) out.push({ type: "reasoning", text: emit });
      this.pending = this.pending.slice(this.pending.length - keep);
      return out;
    }
  }
}

function parseFrame(frame: string): Chunk | "done" | null {
  const payload = frame
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("\n");
  if (!payload) return null;
  if (payload === "[DONE]") return "done";
  try {
    return JSON.parse(payload) as Chunk;
  } catch {
    throw new ProviderError("Malformed streaming response", "invalid_stream");
  }
}

function requestBody(
  model: string,
  provider: ProviderSpec,
  options: StreamOptions,
  minimal: boolean,
) {
  return JSON.stringify({
    model,
    // The minimal retry asks without the hour, too.
    messages: withCacheBreakpoints(provider.id, model, options.messages, {
      ttl: minimal ? undefined : options.promptCacheTtl,
    }),
    stream: true,
    max_tokens: options.maxTokens,
    temperature: options.temperature,
    top_p: options.topP,
    // GDPR: OpenRouter may only route to endpoints that neither store nor
    // train on prompts. Kept on the minimal retry too: it is not optional.
    ...(provider.id === "openrouter"
      ? { provider: { data_collection: "deny" } }
      : {}),
    ...(minimal
      ? {}
      : {
          stream_options: { include_usage: true },
          ...(provider.id === "openrouter" ? { usage: { include: true } } : {}),
        }),
  });
}

function timeoutError(phase: "first" | "idle" | "total") {
  return new ProviderError(
    phase === "first"
      ? "The model did not start answering in time"
      : phase === "idle"
        ? "The model stopped sending its answer"
        : "The model did not finish its answer in time",
    "timeout",
    408,
    true,
  );
}

async function openStream(
  provider: ProviderSpec,
  model: string,
  options: StreamOptions,
  signal: AbortSignal,
): Promise<{ response: Response; channel: Channel | null }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  // A UnoRouter model whose every channel needs a transfer consent is not
  // asked at all, also when it was picked before it left the lists: a
  // customer's prompt must not depend on what the account consented to.
  if (provider.id === "unorouter" && !unoRouterMayCarry(model)) {
    throw new ProviderError(
      `${model} is served only through channels that need a consent to a transfer to a country without adequate data protection`,
      "model_not_configured",
      403,
      true,
    );
  }
  const channels = await channelsFor(provider, model, options.fetchImpl);
  if (channels?.length === 0) throw noChannel(provider, model);
  const attempts = attemptsFor(provider.keys, channels ?? []);
  let lastError: ProviderError | undefined;
  for (let index = 0; index >= 0 && index < attempts.length;) {
    const { key, channel } = attempts[index];
    let next = -1;
    let minimal = false;
    // The minimal retry after a refusal of a call that asked for the
    // hour-long cache: if it then answers, the hour was the problem.
    let droppedLongCache = false;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let response: Response;
      try {
        response = await fetchImpl(provider.chatUrl, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
            Accept: "text/event-stream",
            ...provider.headers,
            ...channelHeader(channel),
          },
          body: requestBody(model, provider, options, minimal),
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
        next = nextAttempt(attempts, index, true);
        break;
      }
      if (response.ok) {
        if (droppedLongCache) noteLongCacheRefused();
        noteLimits(
          formatModelRef({ provider: provider.id, model }),
          response.headers,
        );
        return { response, channel };
      }
      const failure = await classifyFailure(response);
      // Some OpenAI-compatible servers refuse the optional usage fields, or
      // the hour-long cache: ask once more without them.
      const askedLongCache =
        !minimal &&
        longCacheApplies(provider.id, model, options.promptCacheTtl);
      if (
        !minimal &&
        response.status === 400 &&
        (askedLongCache ||
          /stream_options|include_usage|usage|unrecognized|extra (inputs|fields)/i.test(
            failure.message,
          ))
      ) {
        droppedLongCache = askedLongCache;
        minimal = true;
        continue;
      }
      if (failure.code === "model_not_configured") {
        hideModel(
          formatModelRef({ provider: provider.id, model }),
          Date.now(),
          // A missing transfer consent waits on the account owner.
          /consent_required/i.test(failure.message)
            ? CONSENT_HIDE_MS
            : undefined,
        );
      }
      next = nextAttempt(attempts, index, failure.status === 401);
      const last = next < 0;
      if (failure.code === "insufficient_credit") {
        // The funded key was only disturbed: a spare key without credit
        // says nothing about it and must not take the service off.
        if (
          lastError &&
          lastError.code !== "credential_rejected" &&
          key !== attempts[0].key
        )
          throw lastError;
        noteNoCredit(formatModelRef({ provider: provider.id, model }));
      }
      if (failure.code === "rate_limited") {
        noteRateLimit(
          formatModelRef({ provider: provider.id, model }),
          failure.retryAfterMs,
          Date.now(),
          failure.message,
        );
      }
      if (failure.code === "credential_rejected" && last) {
        // Every key refused. A 403 is about the model asked for: provider
        // diagnostics 2026-12-07, the same three UnoRouter keys answered
        // two free models and refused seven with 403. Only that model
        // leaves the lists, and the call goes on to the provider's others.
        if (failure.status === 403) {
          hideModel(formatModelRef({ provider: provider.id, model }));
          throw new ProviderError(
            failure.message,
            "model_not_configured",
            403,
            true,
          );
        }
        // A 401 is about the key: the provider is out for an hour.
        noteCredentialRejected(provider.id);
      }
      if (!keyFailoverAllowed(failure) || last) throw failure;
      lastError = failure;
      break;
    }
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

/** A UnoRouter model without a channel a customer's prompt may take now. */
export function noChannel(provider: ProviderSpec, model: string) {
  hideModel(
    formatModelRef({ provider: provider.id, model }),
    Date.now(),
    NO_CHANNEL_HIDE_MS,
  );
  return new ProviderError(
    `${model} has no channel with adequate data protection right now`,
    "model_not_configured",
    403,
    true,
  );
}

/**
 * The usage with what the call cost on the channel it took: the listed price
 * is the cheapest channel's, and prices move between two snapshots.
 */
export function withChannelCost(
  usage: GatewayUsage,
  model: string,
  channel: Channel | null,
): GatewayUsage {
  if (!channel?.input || !channel.output || usage.costUsd) return usage;
  return {
    ...usage,
    costUsd: callCostUsd(
      {
        id: model,
        free: false,
        inputPerMillionUsd: channel.input,
        outputPerMillionUsd: channel.output,
      },
      usage,
    ),
  };
}

/** Streams one answer. Throws ProviderError (name "ProviderError") on refusal. */
export async function* streamGateway(
  options: StreamOptions,
): AsyncGenerator<GatewayEvent> {
  await keysReady();
  const ref = parseModelRef(currentRef(options.ref));
  if (!ref) {
    throw new ProviderError(
      "Unknown model reference",
      "model_not_configured",
      400,
    );
  }
  const provider = providerById(ref.provider);
  if (!provider) {
    throw new ProviderError(
      `${ref.provider} has no API key in this deployment`,
      "provider_not_configured",
      503,
    );
  }

  const controller = new AbortController();
  const abort = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  const watch: { timedOut: "first" | "idle" | "total" | null } = {
    timedOut: null,
  };
  const total = options.maxAttemptMs
    ? setTimeout(() => {
        watch.timedOut = "total";
        controller.abort(timeoutError("total"));
      }, options.maxAttemptMs)
    : undefined;
  const firstWord = options.firstWordTimeoutMs
    ? setTimeout(() => {
        watch.timedOut = "first";
        controller.abort(timeoutError("first"));
      }, options.firstWordTimeoutMs)
    : undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (phase: "first" | "idle") => {
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        watch.timedOut = phase;
        controller.abort(timeoutError(phase));
      },
      phase === "first"
        ? (options.firstByteTimeoutMs ?? 60_000)
        : (options.idleTimeoutMs ?? 90_000),
    );
  };

  arm("first");
  const splitter = new ThinkSplitter();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    let response: Response;
    let channel: Channel | null;
    try {
      ({ response, channel } = await openStream(
        provider,
        ref.model,
        options,
        controller.signal,
      ));
    } catch (error) {
      if (watch.timedOut) throw timeoutError(watch.timedOut);
      throw error;
    }
    if (!response.body) {
      throw new ProviderError(
        "Streaming response body is missing",
        "invalid_stream",
      );
    }
    const priced = (event: GatewayEvent): GatewayEvent => {
      if (event.type === "usage")
        return {
          type: "usage",
          usage: withChannelCost(event.usage, ref.model, channel),
        };
      clearTimeout(firstWord);
      return event;
    };
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finished = false;
    while (!finished) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        if (watch.timedOut) throw timeoutError(watch.timedOut);
        throw error;
      }
      if (chunk.done) break;
      arm("idle");
      buffer += decoder.decode(chunk.value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        const parsed = parseFrame(frame);
        if (parsed === "done") {
          finished = true;
          break;
        }
        if (!parsed) continue;
        for (const event of handleChunk(parsed, splitter)) yield priced(event);
      }
    }
    if (buffer.trim()) {
      const parsed = parseFrame(buffer);
      if (parsed && parsed !== "done")
        for (const event of handleChunk(parsed, splitter)) yield priced(event);
    }
    for (const event of splitter.flush()) yield event;
  } finally {
    clearTimeout(timer);
    clearTimeout(total);
    clearTimeout(firstWord);
    options.signal?.removeEventListener("abort", abort);
    if (reader) {
      try {
        await reader.cancel();
      } catch {
        // already closed
      }
    }
  }
}

function* handleChunk(
  chunk: Chunk,
  splitter: ThinkSplitter,
): Generator<GatewayEvent> {
  if (chunk.error) {
    const message =
      chunk.error.message || "The provider reported an error mid-answer";
    const code = String(chunk.error.code ?? "");
    throw new ProviderError(
      message,
      code === "429" || /rate/i.test(message)
        ? "rate_limited"
        : /credit|balance|insufficient/i.test(message)
          ? "insufficient_credit"
          : "provider_error",
      Number(code) || undefined,
    );
  }
  const choice = chunk.choices?.[0];
  const delta = choice?.delta ?? choice?.message;
  const thought = delta?.reasoning_content ?? delta?.reasoning;
  if (thought) yield { type: "reasoning", text: thought };
  if (delta?.content) {
    for (const event of splitter.push(delta.content)) yield event;
  }
  if (chunk.usage)
    yield { type: "usage", usage: normalizeGatewayUsage(chunk.usage) };
}

/** The whole answer at once (built on the stream). */
export async function completeGateway(options: StreamOptions) {
  let text = "";
  let reasoning = "";
  let usage: GatewayUsage = {};
  for await (const event of streamGateway(options)) {
    if (event.type === "text") text += event.text;
    else if (event.type === "reasoning") reasoning += event.text;
    else usage = { ...usage, ...event.usage };
  }
  return { text, reasoning, usage };
}
