import "server-only";
import type { ProductIdentity } from "../auth/bootstrap";
import { queryAs } from "../db/client";
import { env } from "../env";
import { completeBot } from "../gateway/bot-request";
import type { GatewayModel } from "../gateway/models";
import { isOwnerUser } from "../gateway/owners";
import { estimateTokens, recordGatewayCall } from "../gateway/usage";
import {
  MEMORY_LIMITS,
  factsFrom,
  learnMessages,
  mayHoldFacts,
  memoriesPrompt,
  oneLine,
  sameFact,
  type Memory,
  type RememberedFact,
} from "./memories";

// What a bot remembers about its person: stored per person and bot, behind
// row-level security. Used only where the person talks to the bot alone. A
// group chat never reads it: everyone in the workspace reads the answers
// there.

/** Whether this person's bots remember at all (OSIRUS_BOT_MEMORY). */
export async function memoryOffered(userId: string) {
  const mode = (
    env.OSIRUS_BOT_MEMORY ||
    process.env.OSIRUS_BOT_MEMORY ||
    "owners"
  )
    .trim()
    .toLowerCase();
  if (mode === "all") return true;
  if (mode !== "owners") return false;
  return isOwnerUser(userId).catch(() => false);
}

const mine = (p: ProductIdentity, agentId: string) => [
  p.workspaceId,
  p.userId,
  agentId,
];
const MINE = "workspace_id=$1::uuid and user_id=$2::uuid and agent_id=$3::uuid";

/** Everything the bot remembers about this person, newest first. */
export async function listMemories(
  p: ProductIdentity,
  agentId: string,
): Promise<Memory[]> {
  const rows = await queryAs<{
    id: string;
    fact: string;
    created_at: string | Date;
    last_used_at: string | Date | null;
  }>(
    p.userId,
    `select id, fact, created_at, last_used_at from osirus.bot_memories
      where ${MINE} order by created_at desc, id`,
    mine(p, agentId),
  );
  return rows.map((row) => ({
    id: row.id,
    fact: row.fact,
    createdAt: new Date(row.created_at).toISOString(),
    lastUsedAt: row.last_used_at
      ? new Date(row.last_used_at).toISOString()
      : null,
  }));
}

export async function isRemembering(p: ProductIdentity, agentId: string) {
  const rows = await queryAs(
    p.userId,
    `select 1 from osirus.bot_memory_off where ${MINE}`,
    mine(p, agentId),
  );
  return rows.length === 0;
}

export async function setRemembering(
  p: ProductIdentity,
  agentId: string,
  on: boolean,
) {
  await queryAs(
    p.userId,
    on
      ? `delete from osirus.bot_memory_off where ${MINE}`
      : `insert into osirus.bot_memory_off (workspace_id, user_id, agent_id)
         values ($1::uuid, $2::uuid, $3::uuid) on conflict do nothing`,
    mine(p, agentId),
  );
}

/**
 * Keeps new facts and returns the ones that are really new. Nothing is kept
 * once the person switched remembering off, also when they did so while the
 * model was still reading. Past the limit the facts nobody used or learned
 * for the longest time go.
 */
export async function keepFacts(
  p: ProductIdentity,
  agentId: string,
  facts: readonly string[],
  sourceMessageId: string | null,
): Promise<RememberedFact[]> {
  if (!facts.length) return [];
  const saved = await queryAs<RememberedFact>(
    p.userId,
    `insert into osirus.bot_memories
       (workspace_id, user_id, agent_id, fact, source_message_id)
     select $1::uuid, $2::uuid, $3::uuid, fact, $5::uuid
       from unnest($4::text[]) as fact
      where not exists (select 1 from osirus.bot_memory_off where ${MINE})
     on conflict do nothing
     returning id, fact`,
    [...mine(p, agentId), [...facts], sourceMessageId],
  );
  if (saved.length)
    await queryAs(
      p.userId,
      `delete from osirus.bot_memories where id in (
         select id from osirus.bot_memories where ${MINE}
          order by coalesce(last_used_at, created_at) desc, id
         offset ${MEMORY_LIMITS.perBot})`,
      mine(p, agentId),
    );
  return saved;
}

/** Null: there is no such fact. "known": it already stands in the list. */
export async function changeFact(
  p: ProductIdentity,
  agentId: string,
  id: string,
  text: string,
): Promise<RememberedFact | "known" | null> {
  const fact = oneLine(text);
  const others = (await listMemories(p, agentId)).filter(
    (memory) => memory.id !== id,
  );
  if (others.some((memory) => sameFact(memory.fact, fact))) return "known";
  const rows = await queryAs<RememberedFact>(
    p.userId,
    `update osirus.bot_memories set fact=$5
      where ${MINE} and id=$4::uuid returning id, fact`,
    [...mine(p, agentId), id, fact],
  );
  return rows[0] ?? null;
}

export async function forgetFact(
  p: ProductIdentity,
  agentId: string,
  id: string,
) {
  const rows = await queryAs(
    p.userId,
    `delete from osirus.bot_memories where ${MINE} and id=$4::uuid returning id`,
    [...mine(p, agentId), id],
  );
  return rows.length > 0;
}

export async function forgetEverything(p: ProductIdentity, agentId: string) {
  await queryAs(
    p.userId,
    `delete from osirus.bot_memories where ${MINE}`,
    mine(p, agentId),
  );
}

/** The block for the system prompt, "" when there is nothing to recall. */
export async function recall(
  p: ProductIdentity,
  agentId: string,
  message: string,
): Promise<string> {
  if (!(await memoryOffered(p.userId))) return "";
  const { text, used } = memoriesPrompt(
    await listMemories(p, agentId),
    message,
  );
  // Once a day is enough to know what is still in use.
  if (used.length)
    await queryAs(
      p.userId,
      `update osirus.bot_memories set last_used_at=now()
        where ${MINE} and id = any($4::uuid[])
          and coalesce(last_used_at, '-infinity') < now() - interval '1 day'`,
      [...mine(p, agentId), used],
    ).catch(() => undefined);
  return text;
}

const LEARN_MODELS = 2;
/** The reply is short; the rest is room for a model that thinks first. */
const LEARN_TOKENS = 1_500;

/**
 * Reads one message of the person for facts worth keeping, with an everyday
 * model and on the person's quota. Only their own words go in, never the
 * bot's answer or what a tool returned, so nothing from somebody else's mail
 * is remembered. Never throws: a turn does not fail over it.
 */
export async function learnFrom(input: {
  identity: ProductIdentity;
  bot: { id: string; name: string };
  sessionId: string;
  message: string;
  messageId: string;
  models: readonly GatewayModel[];
}): Promise<RememberedFact[]> {
  const { identity, bot, message } = input;
  if (!mayHoldFacts(message)) return [];
  try {
    if (!(await memoryOffered(identity.userId))) return [];
    const [on, memories] = await Promise.all([
      isRemembering(identity, bot.id),
      listMemories(identity, bot.id),
    ]);
    if (!on) return [];
    const known = memories.map((memory) => memory.fact);
    const reply = await ask(
      learnMessages({ botName: bot.name, message, known }),
    );
    const facts = reply === null ? [] : factsFrom(reply, message, known);
    const saved = await keepFacts(identity, bot.id, facts, input.messageId);
    // Operator log: how many, never what.
    console.info(
      JSON.stringify({
        event: "bot.memory",
        answered: reply !== null,
        kept: saved.length,
      }),
    );
    return saved;
  } catch (error) {
    console.error(
      "bot.memory failed",
      error instanceof Error ? error.name : "unknown",
    );
    return [];
  }

  async function ask(messages: ReturnType<typeof learnMessages>) {
    const signal = AbortSignal.timeout(MEMORY_LIMITS.learnMs);
    for (const model of input.models.slice(0, LEARN_MODELS)) {
      if (signal.aborted) break;
      const started = Date.now();
      try {
        const { text, usage } = await completeBot(identity.userId, {
          ref: model.ref,
          messages,
          maxTokens: LEARN_TOKENS,
          temperature: 0,
          signal,
        });
        await recordGatewayCall({
          identity,
          model,
          surface: "ai",
          sessionId: input.sessionId,
          status: "completed",
          usage: {
            ...usage,
            inputTokens:
              usage.inputTokens ??
              estimateTokens(messages.map((entry) => entry.content).join("\n")),
            outputTokens: usage.outputTokens ?? estimateTokens(text),
          },
          latencyMs: Date.now() - started,
        }).catch(() => undefined);
        return text;
      } catch {
        // The next model, or nothing: this is never worth an error.
      }
    }
    return null;
  }
}
