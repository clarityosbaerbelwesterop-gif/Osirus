import { unoRouterOnly } from "@/lib/env";
import type { GatewayModel } from "./models";

// Which model answers, when the person does not choose one (everywhere but
// Code). Three classes:
//   top       hard, long or high-stakes work, and expert bots
//   balanced  ordinary questions
//   fast      greetings and one-liners
// A thread keeps its model; a harder follow-up may move it up a class,
// never down, so one conversation stays on one model unless it needs more.

export type ModelTier = "top" | "balanced" | "fast";

const TIER_ORDER: Record<ModelTier, number> = { fast: 0, balanced: 1, top: 2 };

/**
 * The class a plan answers on: paid plans always the top class (owner's
 * decision 2026-12-01, the cost counts against their own quota); the free
 * plan the class the message needs.
 */
export function planTier(freeOnly: boolean, wanted: ModelTier): ModelTier {
  return freeOnly ? wanted : "top";
}

export function higherTier(a: ModelTier, b: ModelTier): ModelTier {
  return TIER_ORDER[a] >= TIER_ORDER[b] ? a : b;
}

/** This class and the ones below it, best first. */
export function tiersFrom(tier: ModelTier): ModelTier[] {
  return (["top", "balanced", "fast"] as const).filter(
    (other) => TIER_ORDER[other] <= TIER_ORDER[tier],
  );
}

// "mini" as a word of its own: inside "gemini" it classed every Gemini
// model, Gemini Pro included, as small (customer review 2026-12-01).
const SMALL =
  /(\bmini\b|nano|small|lite|flash|haiku|tiny|luna|\b[1-9](\.\d)?b\b|[-_/][1-9](\.\d)?b\b|-8b|-7b|-3b|-1b|e2b|e4b)/i;

/** The class a listed model belongs to. */
export function tierOf(model: Pick<GatewayModel, "id" | "rank">): ModelTier {
  if (SMALL.test(model.id)) return "fast";
  // Ranks below 30 are the frontier families (models.ts FAMILY_RANK).
  return model.rank < 30 ? "top" : "balanced";
}

const HARD =
  /(architekt|architect|strateg|analys|analyz|vergleich|compare|beweis|prove|proof|optimi[sz]|refactor|sicherheit|security|migration|konzept|business ?plan|vertrag|contract|rechtlich|legal|steuer|\btax|finanz|financ|algorithm|mathe|\bmath|gleichung|equation|integral|recherch|research|detailliert|detailed|schritt f(ü|ue)r schritt|step by step|debug|stack ?trace|exception|traceback|datenbank|database|schema|skalier|scal(e|ing)|performance|produktion|production|deploy|kubernetes|terraform|machine learning|neuronal|neural)/i;

const TRIVIAL =
  /^(hi|hallo|hey|moin|servus|danke|thanks|thank you|ok|okay|super|cool|gut|ja|nein|yes|no|guten (morgen|tag|abend)|wie geht'?s|what'?s up)[\s!.?]*$/i;

/**
 * How demanding one message is. Size, code, expert topics, several asks and a
 * long thread each push it up; a greeting is "fast".
 */
export function classifyDifficulty(input: {
  message: string;
  historyChars?: number;
  attachments?: number;
}): { tier: ModelTier; score: number } {
  const text = input.message.trim();
  if (TRIVIAL.test(text)) return { tier: "fast", score: 0 };
  let score = 0;
  if (text.length > 1500) score += 2;
  else if (text.length > 280) score += 1;
  if (/```|^\s{4}\S|;\s*$|\bfunction\b|=>|\bdef \w+\(|\bclass \w+/m.test(text))
    score += 1;
  const hard = text.match(new RegExp(HARD.source, "gi"))?.length ?? 0;
  score += Math.min(hard, 2) * 1.5;
  const asks =
    (text.match(/\?/g)?.length ?? 0) +
    (text.match(/^\s*(\d+[.)]|[-*•])\s+/gm)?.length ?? 0);
  if (asks >= 3) score += 1;
  if ((input.historyChars ?? 0) > 8000) score += 1;
  if ((input.attachments ?? 0) > 0) score += 1;
  if (score >= 3) return { tier: "top", score };
  if (score >= 1 || text.length > 60) return { tier: "balanced", score };
  return { tier: "fast", score };
}

const EXPERT_ROLE =
  /(engineer|ingenieur|entwickler|developer|programm|software|code|coding|database|datenbank|\bdb\b|sql|architect|architekt|devops|security|sicherheit|analyst|analys|data scien|research|forsch|wissenschaft|scien|legal|jurist|anwalt|recht|finance|finanz|steuer|accountant|buchhalt|mathemat|arzt|doctor|medic|cto|ceo|cfo|strateg|consult|berater|manufact|hersteller|produktion)/i;

const CODING_ROLE =
  /(engineer|ingenieur|entwickler|developer|programm|software|code|coding|database|datenbank|\bdb\b|sql|devops|frontend|backend|fullstack|api)/i;

type BotLike = {
  name: string;
  description?: string | null;
  system_prompt?: string | null;
};

function botText(bot: BotLike) {
  return `${bot.name} ${bot.description ?? ""} ${(bot.system_prompt ?? "").slice(0, 2000)}`;
}

/**
 * A bot's own class, from what it does: experts get the top class, every
 * other bot at least the everyday class (owner's request 2026-11-30: every
 * bot gets enough capacity; a light role is no reason for a weak model).
 */
export function botTier(bot: BotLike): ModelTier {
  const text = botText(bot);
  if (EXPERT_ROLE.test(text)) return "top";
  return "balanced";
}

/**
 * The class for one message to a bot: its own class, or higher when the
 * message is harder than its role suggests (a hard question to a friendly
 * helper bot gets a top model).
 */
export function botTierFor(
  bot: BotLike,
  input: { message: string; historyChars?: number; attachments?: number },
): ModelTier {
  return higherTier(botTier(bot), classifyDifficulty(input).tier);
}

/** Bots whose work is software or data prefer the strongest coding models. */
export function botWantsCoding(bot: BotLike) {
  return CODING_ROLE.test(botText(bot));
}

const CODING_MODEL =
  /(coder|codestral|devstral|claude|gpt-5|qwen-?3|kimi|glm-(4\.[5-9]|5)|deepseek-(v3|r1|chat)|grok-(4|code))/i;

/**
 * The models to try for a class, best first: `lead` (measured or already in
 * use), then the class itself, the next stronger, the weaker. `coding` and
 * `reasoning` move those models to the front within each class.
 */
export function candidatesFor(
  models: readonly GatewayModel[],
  tier: ModelTier,
  options: {
    coding?: boolean;
    reasoning?: boolean;
    limit?: number;
    /**
     * At most this many models from one service: a rate-limited or unfunded
     * key fails all its models alike, so one service cannot use up the chain.
     */
    perProvider?: number;
    /** Extra rank for a model, e.g. recent failures or slowness. */
    penalty?: (ref: string) => number;
    /** Tried first, in this order. */
    lead?: readonly GatewayModel[];
    /**
     * Models asked only after every other one, e.g. inside the wait their
     * last rate limit asked for: a ready model of any class answers sooner.
     */
    waiting?: (ref: string) => boolean;
  } = {},
): GatewayModel[] {
  const order: ModelTier[] =
    tier === "top"
      ? ["top", "balanced", "fast"]
      : tier === "balanced"
        ? ["balanced", "top", "fast"]
        : ["fast", "balanced", "top"];
  const score = (model: GatewayModel) => {
    let value = model.rank;
    if (options.coding && CODING_MODEL.test(model.id)) value -= 6;
    // Thinking models are slow; outside "reasoning" they go after the rest.
    if (model.reasoning && !options.reasoning) value += 8;
    if (options.reasoning && model.reasoning) value -= 30;
    return value + (options.penalty?.(model.ref) ?? 0);
  };
  const out: GatewayModel[] = [...(options.lead ?? [])];
  for (const wanted of order) {
    out.push(
      ...models
        .filter((model) => tierOf(model) === wanted)
        .sort((a, b) => score(a) - score(b) || a.ref.localeCompare(b.ref)),
    );
  }
  const unique = out.filter(
    (model, index) =>
      out.findIndex((other) => other.ref === model.ref) === index,
  );
  const waits = (model: GatewayModel) => options.waiting?.(model.ref) ?? false;
  const ordered = [
    ...unique.filter((model) => !waits(model)),
    ...unique.filter(waits),
  ];
  const perService = new Map<string, number>();
  // The only source has no other service to leave room for.
  const single = unoRouterOnly();
  const spread = ordered.filter((model) => {
    if (options.perProvider === undefined || single) return true;
    const used = perService.get(model.provider) ?? 0;
    perService.set(model.provider, used + 1);
    return used < options.perProvider;
  });
  return spread.slice(0, options.limit ?? spread.length);
}

/**
 * Failures that hold for every model of one service (its key is limited,
 * unfunded or refused): the chain skips that service's other models.
 */
export const PROVIDER_WIDE_CODES = new Set([
  "rate_limited",
  "insufficient_credit",
  "credential_rejected",
  "provider_not_configured",
]);

const UNOROUTER_FREE = /^unorouter:.+:free$/;

/**
 * Whether a failure of `ref` holds for its service's other models too. A
 * UnoRouter free model is capped on its own: one request a minute per free
 * model and account, and its docs answer a 429 with "wait for Retry-After,
 * then retry or switch models". Production 2026-12-14: three of its free
 * models answered within seconds of each other's 429, but the chain had
 * already dropped the whole service after the first one and failed.
 * Missing credit on UnoRouter is the model's own as well: a free one was
 * refused for it while the paid one kept answering (2026-12-25), and when
 * the account ran dry its free ones still answered, but every run had
 * dropped them with the paid one and stood still (2026-12-26).
 */
export function failsWholeService(code: string, ref: string) {
  if (!PROVIDER_WIDE_CODES.has(code)) return false;
  if (code === "insufficient_credit") return !ref.startsWith("unorouter:");
  return !(code === "rate_limited" && capsEachModel(ref));
}

/**
 * A model whose rate limit is its own, not its service's. As the only
 * source UnoRouter's paid models count here too: each runs on channels of
 * its own, and dropping the service would leave no one to answer.
 */
export function capsEachModel(ref: string) {
  return (
    UNOROUTER_FREE.test(ref) ||
    (ref.startsWith("unorouter:") && unoRouterOnly())
  );
}

/** Error codes after which the next candidate is tried (before any text). */
export const FALLBACK_CODES = new Set([
  "rate_limited",
  "provider_unavailable",
  "model_not_configured",
  "insufficient_credit",
  "credential_rejected",
  "provider_not_configured",
  "timeout",
  "empty_response",
  "invalid_stream",
  "provider_error",
]);

/** A free model with a paid one behind it: the paid one is worth hurrying to. */
export function givesWay(
  model: Pick<GatewayModel, "free">,
  next: readonly Pick<GatewayModel, "free">[],
) {
  return model.free && next.some((other) => !other.free);
}

/**
 * How long an answer waits for a model's first word before the next one is
 * asked. The last one gets what is left of the caller's budget. A free model
 * with a paid one behind it gets a moment only: in production on 2026-12-25
 * the small paid model wrote its first word after 2 to 4 s, while a free one
 * took 18 s for "Hallo".
 */
export function patienceFor(
  model: Pick<GatewayModel, "free" | "reasoning">,
  next: readonly Pick<GatewayModel, "free">[],
) {
  if (!next.length) return 45_000;
  if (givesWay(model, next)) return 6_000;
  return model.reasoning ? 20_000 : 12_000;
}

const REASONING_TASK =
  /(beweis|prove|proof|mathe|\bmath|gleichung|equation|integral|ableitung|derivative|wahrscheinlich|probabilit|logik|logic|rätsel|puzzle|optimier|optimi[sz]e|algorithm)/i;

/** Proofs, maths and puzzles go to a thinking model first. */
export function wantsReasoning(message: string) {
  return REASONING_TASK.test(message);
}
