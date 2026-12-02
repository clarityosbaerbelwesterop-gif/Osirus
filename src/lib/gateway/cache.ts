import { createHash } from "node:crypto";
import type { GatewayMessage } from "./stream";

// Exact-answer cache per server instance: the same model asked the very
// same conversation within 30 minutes gets the stored answer without a new
// model call. "Regenerate" bypasses it. Answers are kept per workspace so
// one person never sees another's cached text.

const MAX_ENTRIES = 400;
const TTL_MS = 30 * 60 * 1000;

type Entry = {
  at: number;
  text: string;
  reasoning: string;
  modelName?: string | null;
};

const entries = new Map<string, Entry>();

/**
 * The same question asked again with other spacing, a capital or small
 * first letter, or another closing mark ("Was ist RLS?" / "was ist  RLS")
 * is the same question. Only for one-line text, whose meaning such
 * differences do not change; text with several lines (code, lists) keeps
 * every character but trailing spaces.
 */
export function normalizeQuestion(text: string) {
  const trimmed = text
    .normalize("NFC")
    .replace(/[ \t]+$/gm, "")
    .trim();
  if (trimmed.includes("\n")) return trimmed;
  const collapsed = trimmed.replace(/\s+/g, " ").replace(/[\s?!.。…]+$/u, "");
  return collapsed.charAt(0).toLocaleLowerCase("de-DE") + collapsed.slice(1);
}

export function answerCacheKey(input: {
  scope: string;
  ref: string;
  messages: readonly GatewayMessage[];
}) {
  // The question is the last message; everything before it stays exact.
  const last = input.messages.length - 1;
  const messages = input.messages.map((message, index) =>
    index === last &&
    message.role === "user" &&
    typeof message.content === "string"
      ? { ...message, content: normalizeQuestion(message.content) }
      : message,
  );
  return createHash("sha256")
    .update(JSON.stringify([input.scope, input.ref, messages]))
    .digest("hex");
}

/**
 * The key for an answer shared across workspaces: only for a conversation
 * that is nothing but Osirus' own system prompt and one of its own sample
 * prompts (sample-prompts.ts), so it holds nothing personal.
 */
export function sharedAnswerKey(input: {
  ref: string;
  messages: readonly GatewayMessage[];
}) {
  return answerCacheKey({ scope: "shared", ...input });
}

export function cachedAnswer(key: string, now = Date.now()): Entry | null {
  const entry = entries.get(key);
  if (!entry) return null;
  if (now - entry.at > TTL_MS) {
    entries.delete(key);
    return null;
  }
  // Refresh recency.
  entries.delete(key);
  entries.set(key, entry);
  return entry;
}

export function storeAnswer(
  key: string,
  value: { text: string; reasoning: string; modelName?: string | null },
  now = Date.now(),
) {
  if (!value.text.trim()) return;
  entries.delete(key);
  entries.set(key, { at: now, ...value });
  while (entries.size > MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
  }
}

export function resetAnswerCache() {
  entries.clear();
}
