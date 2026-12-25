import "server-only";
import type { ProductIdentity } from "@/lib/auth/bootstrap";
import { modelAccessFor, modelAllowed, type ModelAccess } from "./access";
import {
  hideModel,
  listGatewayModels,
  coolingDown,
  modelPenalty,
  verifiedBackup,
  verifiedLead,
  type GatewayModel,
} from "./models";
import { chatSystemPrompt } from "./prompt";
import {
  botTierFor,
  botWantsCoding,
  candidatesFor,
  classifyDifficulty,
  FALLBACK_CODES,
  planTier,
  failsWholeService,
  tierOf,
  tiersFrom,
  type ModelTier,
} from "./routing";
import { onlyOwnKeysLeft, ownKeysOf } from "@/lib/byok/carry-on";
import { isOwnProviderId, withOwnProviders } from "./providers";
import { completeBot } from "./bot-request";
import type { GatewayAnswer, GatewayMessage } from "./stream";
import { callCostUsd, estimateTokens, recordGatewayCall } from "./usage";

// One complete answer from a bot, outside the streaming chat (group chats).
// Same routing as the chat: the bot's role fixes its class, the best model of
// that class answers, the next one takes over when it fails.

function codeOf(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "provider_error";
}

/** What one model call used, for work with a ceiling of its own. */
export type CallUse = { costUsd: number; tokens: number };

type AnsweringBot = { id: string; name: string; system_prompt: string | null };

/** The models that may answer for this person, best first, on one class. */
export async function answerModels(input: {
  identity: ProductIdentity;
  access: ModelAccess;
  bot: AnsweringBot | null;
  message: string;
  historyChars?: number;
  /** This class instead of the one the bot and the message call for. */
  tier?: ModelTier;
}) {
  const { access, bot } = input;
  const listing = await listGatewayModels();
  // Bring your own key, as in the chat: paid plans only, own keys first, and
  // nothing else once the plan's budget is used up.
  const { own, ownModels } = await ownKeysOf(input.identity, access);
  const allowed = onlyOwnKeysLeft(access)
    ? ownModels
    : listing.models.filter((model) => modelAllowed(model, access));
  // Paid plans answer on the top class, as in the chat (routing.planTier).
  const difficulty = {
    message: input.message,
    historyChars: input.historyChars ?? 0,
  };
  const tier =
    input.tier ??
    planTier(
      access.freeOnly,
      bot ? botTierFor(bot, difficulty) : classifyDifficulty(difficulty).tier,
    );
  const onTier = (wanted: ModelTier): GatewayModel[] =>
    candidatesFor(allowed, wanted, {
      coding: bot ? botWantsCoding(bot) : false,
      limit: 6,
      perProvider: 3,
      penalty: (ref) => modelPenalty(ref),
      waiting: (ref) => coolingDown(ref),
      lead: [
        ...ownModels.filter((model) => tierOf(model) === wanted).slice(0, 2),
        ...verifiedLead(allowed, wanted),
        ...verifiedBackup(allowed),
      ],
    });
  return { own, tier, candidates: onTier(tier), onTier };
}

/** What an answer may cost, and the most tokens it needs. */
export type AnswerCeiling = { costUsd: number; maxTokens: number };

/** Below this a model that thinks first may end before it has written. */
const MIN_ANSWER_TOKENS = 2_000;

/**
 * How long this model may answer without passing the ceiling, or 0 when that
 * is too short to be an answer. The person's own key costs Osirus nothing.
 */
export function answerRoom(
  model: GatewayModel,
  chars: number,
  ceiling: AnswerCeiling,
) {
  if (isOwnProviderId(model.provider)) return ceiling.maxTokens;
  const costOf = (outputTokens: number) =>
    callCostUsd(model, { inputTokens: Math.ceil(chars / 4), outputTokens });
  const reading = costOf(0);
  const writing = costOf(ceiling.maxTokens) - reading;
  if (reading + writing <= ceiling.costUsd) return ceiling.maxTokens;
  const room = Math.floor(
    ((ceiling.costUsd - reading) / writing) * ceiling.maxTokens,
  );
  return room >= MIN_ANSWER_TOKENS ? room : 0;
}

export async function botAnswer(input: {
  identity: ProductIdentity;
  user: { email: string | null; emailVerified?: boolean };
  /** Null: Osirus itself answers (Agents), e.g. through the MCP server. */
  bot: AnsweringBot | null;
  content: string;
  /** Earlier turns of a group chat, as one block the bot reads first. */
  context?: string | null;
  surface: string;
  signal?: AbortSignal;
  /**
   * Whoever asked can end the answer with this. What had been written by then
   * is charged, as in the chat; a call that ends for any other reason is not.
   */
  stop?: AbortSignal;
  /** Work without a session (a routine) already knows what is allowed. */
  access?: ModelAccess;
  tier?: ModelTier;
  sessionId?: string | null;
  /** A model too dear for this is left out, then a smaller class answers. */
  ceiling?: AnswerCeiling;
  onCall?: (use: CallUse) => void;
}): Promise<{ text: string; modelName: string } | { error: string }> {
  const access =
    input.access ??
    (await modelAccessFor({
      userId: input.identity.userId,
      email: input.user.email,
      emailVerified: input.user.emailVerified,
    }));
  const spent = Boolean(access.quota && !access.quota.allowed);
  if (spent && !onlyOwnKeysLeft(access)) return { error: "quota_exhausted" };
  const { own, tier, candidates, onTier } = await answerModels({
    identity: input.identity,
    access,
    bot: input.bot,
    message: input.content,
    historyChars: input.context?.length,
    tier: input.tier,
  });
  const messages: GatewayMessage[] = [
    {
      role: "system",
      content:
        chatSystemPrompt({
          botName: input.bot?.name ?? null,
          botPrompt: input.bot?.system_prompt ?? null,
        }) +
        (input.context && input.bot
          ? `\n\nDu bist Teil eines Gruppenchats. Antworte als ${input.bot.name} auf die letzte Nachricht; beziehe dich, wo es hilft, auf das bisher Gesagte.\n\n${input.context}`
          : ""),
    },
    { role: "user", content: input.content },
  ];
  const { ceiling, stop } = input;
  const signal =
    input.signal && stop
      ? AbortSignal.any([input.signal, stop])
      : (input.signal ?? stop);
  const chars = messages.reduce((sum, m) => sum + String(m.content).length, 0);
  const affordable = ceiling
    ? tiersFrom(tier)
        .flatMap((wanted) => (wanted === tier ? candidates : onTier(wanted)))
        .filter(
          (model, index, all) =>
            all.findIndex((other) => other.ref === model.ref) === index &&
            answerRoom(model, chars, ceiling) > 0,
        )
    : candidates;
  if (spent && !affordable.length) return { error: "quota_exhausted" };
  let last = affordable.length ? "provider_error" : "over_ceiling";
  const skipped = new Set<string>();
  for (const model of affordable) {
    if (signal?.aborted) break;
    if (skipped.has(model.provider)) continue;
    const started = Date.now();
    const charge = async (
      status: "completed" | "cancelled",
      answer: Pick<GatewayAnswer, "text" | "usage">,
    ) => {
      const usage = {
        inputTokens: answer.usage.inputTokens ?? Math.ceil(chars / 4),
        outputTokens: answer.usage.outputTokens ?? estimateTokens(answer.text),
        cachedInputTokens: answer.usage.cachedInputTokens,
        costUsd: answer.usage.costUsd,
      };
      await recordGatewayCall({
        identity: input.identity,
        model,
        surface: input.surface,
        sessionId: input.sessionId ?? null,
        status,
        usage,
        latencyMs: Date.now() - started,
      }).catch(() => undefined);
      input.onCall?.({
        costUsd: isOwnProviderId(model.provider)
          ? 0
          : callCostUsd(model, usage),
        tokens: usage.inputTokens + usage.outputTokens,
      });
    };
    const cut: { part?: GatewayAnswer } = {};
    try {
      const request = {
        ref: model.ref,
        messages,
        signal,
        onCut: (part: GatewayAnswer) => {
          cut.part = part;
        },
        ...(ceiling ? { maxTokens: answerRoom(model, chars, ceiling) } : {}),
      };
      const result = await withOwnProviders(own, () =>
        completeBot(input.identity.userId, request),
      );
      if (!result.text.trim())
        throw Object.assign(new Error("empty"), { code: "empty_response" });
      await charge("completed", result);
      return { text: result.text, modelName: model.name };
    } catch (error) {
      last = codeOf(error);
      if (stop?.aborted && cut.part)
        await charge("cancelled", {
          text: cut.part.reasoning + cut.part.text,
          usage: cut.part.usage,
        });
      if (last === "model_not_configured") hideModel(model.ref);
      if (failsWholeService(last, model.ref)) skipped.add(model.provider);
      if (!FALLBACK_CODES.has(last)) break;
    }
  }
  return { error: last };
}
