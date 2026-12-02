import type { ChatContentPart, GatewayMessage } from "./stream";

// Prompt (input) caching.
//
// Providers bill a repeated prompt prefix at a fraction of the input price
// (Anthropic and OpenAI about a tenth, DeepSeek too) when the prefix is
// byte-identical to one they saw minutes ago. Two things make that happen:
//
// 1. Order. What stays the same goes first: the system prompt, then the
//    conversation so far. What changes every turn (recalled memories, file
//    and web material, tool results, the bot computer's output) goes into
//    the last user message, never into the system prompt: one changed byte
//    near the start invalidates everything after it.
// 2. Breakpoints. Anthropic and Gemini behind OpenRouter cache only up to
//    explicit `cache_control` marks; the others cache prefixes by themselves.

export type TurnContext = {
  /** A short German heading the model sees above the block. */
  label: string;
  text: string;
};

/**
 * The messages for one turn, ordered for the provider's prefix cache:
 * [system] [history ...] [user: this turn's context + the message].
 */
export function cacheFriendlyMessages(input: {
  system: string;
  history: readonly GatewayMessage[];
  context: readonly TurnContext[];
  message: string;
}): GatewayMessage[] {
  const blocks = input.context
    .map((block) => ({ ...block, text: block.text.trim() }))
    .filter((block) => block.text);
  const content = blocks.length
    ? `${blocks
        .map((block) => `<${block.label}>\n${block.text}\n</${block.label}>`)
        .join("\n\n")}\n\n${input.message}`
    : input.message;
  return [
    { role: "system", content: input.system },
    ...input.history,
    { role: "user", content },
  ];
}

/** Models whose provider caches only up to explicit breakpoints. */
export function wantsCacheBreakpoints(provider: string, model: string) {
  return (
    provider === "openrouter" && /^(anthropic|google)\//i.test(model.trim())
  );
}

/**
 * Anthropic keeps a cached prefix five minutes by default, one hour when
 * asked: writing costs 2× instead of 1.25× the input price, reading 0.1×
 * either way. In a chat, people often answer after more than five minutes,
 * and then the whole conversation would be written again at 1.25×; with an
 * hour only the new turn is. From about one reply in eight after five
 * minutes, the hour is cheaper. Interactive chat asks for it; a run's tool
 * loop (seconds between calls) keeps the default.
 *
 * Should a provider refuse the field, the call is repeated without it and
 * this instance stops asking for an hour (noteLongCacheRefused).
 */
let longCacheRefusedUntil = 0;

export function noteLongCacheRefused(now = Date.now()) {
  longCacheRefusedUntil = now + 60 * 60 * 1000;
}

export function longCacheAllowed(now = Date.now()) {
  return now >= longCacheRefusedUntil;
}

/** Whether a call asks for the hour: chat, an Anthropic model, not refused here. */
export function longCacheApplies(
  provider: string,
  model: string,
  ttl: "1h" | undefined,
  now = Date.now(),
) {
  return (
    ttl === "1h" &&
    wantsCacheBreakpoints(provider, model) &&
    /^anthropic\//i.test(model.trim()) &&
    longCacheAllowed(now)
  );
}

/** Test hook. */
export function resetLongCache() {
  longCacheRefusedUntil = 0;
}

function marked(
  content: GatewayMessage["content"],
  ttl?: "1h",
): ChatContentPart[] {
  const parts: ChatContentPart[] =
    typeof content === "string" ? [{ type: "text", text: content }] : content;
  if (!parts.length) return parts;
  const lastText = parts.map((part) => part.type).lastIndexOf("text");
  if (lastText < 0) return parts;
  return parts.map((part, index) =>
    index === lastText
      ? part.type === "text"
        ? {
            ...part,
            cache_control: ttl
              ? { type: "ephemeral" as const, ttl }
              : { type: "ephemeral" as const },
          }
        : part
      : part,
  );
}

/**
 * Cache breakpoints for providers that need them: the system prompt, and
 * the last message before the current one, so the whole conversation so far
 * is read from cache on the next turn. Two of Anthropic's four allowed
 * breakpoints. Other models get the messages unchanged.
 */
export function withCacheBreakpoints(
  provider: string,
  model: string,
  messages: readonly GatewayMessage[],
  options: { ttl?: "1h"; now?: number } = {},
): GatewayMessage[] {
  if (!wantsCacheBreakpoints(provider, model) || messages.length === 0)
    return [...messages];
  // The hour only for Anthropic's models, and only while not refused here.
  const ttl = longCacheApplies(provider, model, options.ttl, options.now)
    ? options.ttl
    : undefined;
  const lastSystem = messages.map((m) => m.role).lastIndexOf("system");
  const beforeCurrent = messages.length >= 3 ? messages.length - 2 : -1;
  return messages.map((message, index) =>
    (index === lastSystem && index === 0) ||
    (index === beforeCurrent && index > 0)
      ? { ...message, content: marked(message.content, ttl) }
      : message,
  );
}

/**
 * The share of a call's input billed at the cached rate, by vendor. When
 * the provider reports the call's cost, that figure (which already carries
 * the discount) is used instead.
 */
export function cachedInputFactor(modelId: string) {
  const id = modelId.toLowerCase();
  if (/anthropic|claude/.test(id)) return 0.1;
  if (/deepseek/.test(id)) return 0.1;
  if (/openai\/|gpt-|\bo[134]\b/.test(id)) return 0.1;
  if (/google|gemini|x-ai|grok/.test(id)) return 0.25;
  return 0.5;
}
