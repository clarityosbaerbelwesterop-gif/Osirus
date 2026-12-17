import "server-only";
import type { ProductIdentity } from "@/lib/auth/bootstrap";
import { modelAccessFor, modelAllowed } from "./access";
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
} from "./routing";
import { ownKeyModels, ownProviderSpecs } from "@/lib/byok/store";
import { withOwnProviders } from "./providers";
import { completeBot } from "./bot-request";
import { type GatewayMessage } from "./stream";
import { estimateTokens, recordGatewayCall } from "./usage";

// One complete answer from a bot, outside the streaming chat (group chats).
// Same routing as the chat: the bot's role fixes its class, the best model of
// that class answers, the next one takes over when it fails.

function codeOf(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "provider_error";
}

export async function botAnswer(input: {
  identity: ProductIdentity;
  user: { email: string | null; emailVerified?: boolean };
  /** Null: Osirus itself answers (Agents), e.g. through the MCP server. */
  bot: { id: string; name: string; system_prompt: string | null } | null;
  content: string;
  /** Earlier turns of a group chat, as one block the bot reads first. */
  context?: string | null;
  surface: string;
  signal?: AbortSignal;
}): Promise<{ text: string; modelName: string } | { error: string }> {
  const [access, listing] = await Promise.all([
    modelAccessFor({
      userId: input.identity.userId,
      email: input.user.email,
      emailVerified: input.user.emailVerified,
    }),
    listGatewayModels(),
  ]);
  if (access.quota && !access.quota.allowed)
    return { error: "quota_exhausted" };
  const allowed = listing.models.filter((model) => modelAllowed(model, access));
  // Bring your own key, as in the chat: paid plans only, own keys first.
  const own = access.freeOnly
    ? []
    : await ownProviderSpecs(input.identity).catch(() => []);
  const ownModels = own.length
    ? await ownKeyModels(input.identity, own).catch(() => [])
    : [];
  // Paid plans answer on the top class, as in the chat (routing.planTier).
  const difficulty = {
    message: input.content,
    historyChars: input.context?.length ?? 0,
  };
  const tier = planTier(
    access.freeOnly,
    input.bot
      ? botTierFor(input.bot, difficulty)
      : classifyDifficulty(difficulty).tier,
  );
  const candidates: GatewayModel[] = candidatesFor(allowed, tier, {
    coding: input.bot ? botWantsCoding(input.bot) : false,
    limit: 6,
    perProvider: 3,
    penalty: (ref) => modelPenalty(ref),
    waiting: (ref) => coolingDown(ref),
    lead: [
      ...ownModels.filter((model) => tierOf(model) === tier).slice(0, 2),
      ...verifiedLead(allowed, tier),
      ...verifiedBackup(allowed),
    ],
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
  let last = "provider_error";
  const skipped = new Set<string>();
  for (const model of candidates) {
    if (input.signal?.aborted) break;
    if (skipped.has(model.provider)) continue;
    const started = Date.now();
    try {
      const result = await withOwnProviders(own, () =>
        completeBot(input.identity.userId, {
          ref: model.ref,
          messages,
          signal: input.signal,
        }),
      );
      if (!result.text.trim())
        throw Object.assign(new Error("empty"), { code: "empty_response" });
      await recordGatewayCall({
        identity: input.identity,
        model,
        surface: input.surface,
        sessionId: null,
        status: "completed",
        usage: {
          inputTokens:
            result.usage.inputTokens ??
            estimateTokens(messages.map((m) => String(m.content)).join("\n")),
          outputTokens:
            result.usage.outputTokens ?? estimateTokens(result.text),
          cachedInputTokens: result.usage.cachedInputTokens,
          costUsd: result.usage.costUsd,
        },
        latencyMs: Date.now() - started,
      }).catch(() => undefined);
      return { text: result.text, modelName: model.name };
    } catch (error) {
      last = codeOf(error);
      if (last === "model_not_configured") hideModel(model.ref);
      if (failsWholeService(last, model.ref)) skipped.add(model.provider);
      if (!FALLBACK_CODES.has(last)) break;
    }
  }
  return { error: last };
}
