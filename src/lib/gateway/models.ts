import { createHmac } from "node:crypto";
import { BILLING_CONFIG } from "@/lib/billing/config";
import { env, unoRouterOnly } from "@/lib/env";
import { catalogModel, unoRouterMayCarry } from "@/lib/models/catalog";
import {
  knownOpenRouterFunding,
  knownUnoRouterFunding,
  openRouterCredit,
  resetProviderCredit,
  unoRouterCredit,
} from "./provider-credit";
import { tierOf, type ModelTier } from "./routing";
import {
  dailyLimitText,
  escalatedWaitMs,
  MAX_REPORTED_WAIT_MS,
  readLimitWindows,
  refusalSpentGroup,
  sharedLimitGroup,
  spentForMs,
  untilUtcMidnight,
} from "./limits";
import { poolKey, poolVersion, resetPool } from "@/lib/platform-keys";
import { currentRef, UNOROUTER_FAST, UNOROUTER_TOP } from "./model-source";
import { keysReady } from "./platform-key-store";
import { resetUnoRouterLanes } from "./unorouter-lanes";
import {
  configuredProviders,
  formatModelRef,
  isOwnProviderId,
  parseModelRef,
  providerById,
  type ProviderId,
  type ProviderSpec,
} from "./providers";

// Live model lists of every configured provider, cached per instance.
// A list is fresh for 10 minutes; after that the stale list is served while
// one refresh runs. A provider whose list cannot be read contributes no
// models, and a model that answered "not found" is hidden for an hour.

export type GatewayModel = {
  /** "<provider>:<model id>" -- the value pickers send. */
  ref: string;
  provider: ProviderId;
  providerLabel: string;
  id: string;
  name: string;
  vendor: string;
  /** No money per call (":free" variants, zero-priced, NVIDIA trial credits). */
  free: boolean;
  /** Thinks before answering (shows a reasoning trace). */
  reasoning: boolean;
  contextLength: number | null;
  inputPerMillionUsd: number | null;
  outputPerMillionUsd: number | null;
  /** Lower is better; drives order and the default. */
  rank: number;
};

const FRESH_MS = 10 * 60 * 1000;
const STALE_MS = 6 * 60 * 60 * 1000;
const LIST_TIMEOUT_MS = 6000;
const HIDE_MS = 60 * 60 * 1000;
/**
 * How long the only source stays off after a refused key or an empty
 * balance: an hour without any model would outlast most top-ups.
 */
const ONLY_SOURCE_OFF_MS = 5 * 60 * 1000;
const serviceOffMs = () => (unoRouterOnly() ? ONLY_SOURCE_OFF_MS : HIDE_MS);
/** A model refused for a missing transfer consent: a day (hideModel). */
export const CONSENT_HIDE_MS = 24 * 60 * 60 * 1000;

const NON_CHAT =
  /(embed|rerank|whisper|\btts\b|text-to-speech|speech|\basr\b|audio|transcri|stable-diffusion|sdxl|\bsd3|flux|dall-?e|imagen|image-gen|\bclip\b|nvclip|moderation|guard|safety|parakeet|canary|riva|fastpitch|paligemma|kosmos|deplot|\bocr\b|bge-|\be5-|gte-|retriever|reward|cosmos|video|segment|detect|depth|upscal|inpaint|controlnet|nv-yolox|grounding-dino|ai-synthetic|tokenizer|voyage|lyria|music|groq\/compound|[-/]parse\b|nemotron-parse|\bvila\b|\bneva\b|fuyu|diffusion|calibration|apnea|router\b|-router|auto-router|gpt-image|text-to-image|image-to-image)/i;

const REASONING =
  /(\br1\b|-r1|reasoner|thinking|\bo1\b|\bo3\b|\bo4\b|qwq|grok-([4-9]|\d{2})|gpt-([5-9]|\d{2})|-think|magistral|nemotron-ultra|nemotron-super|deepseek-v3\.1|kimi-k2-thinking|qwen-?3-235b|phi-4-reasoning)/i;

/**
 * Ordered families: earlier is ranked higher in pickers and defaults.
 * Version-agnostic where a family keeps its name across releases: a fixed
 * version (grok-4, gpt-6, claude-opus-4) left the next release (Grok 5,
 * GPT-7, Claude Fable) one class lower than the one it replaces.
 */
const FAMILY_RANK: Array<[RegExp, number]> = [
  [/claude[-.]?(fable|opus|sonnet)/i, 10],
  [/gpt-([6-9]|\d{2})(?!\d)/i, 11],
  [/gpt-5/i, 12],
  [/gemini[-.]?([3-9]|2\.5)(\.\d+)?[-.]?pro/i, 14],
  [/grok-([4-9]|\d{2})(?!\d)/i, 16],
  [/\bo3\b|\bo4\b/i, 18],
  [/deepseek[-.]?(v3|v4|r1|chat|reasoner)/i, 20],
  [/qwen-?3(?!\d)/i, 22],
  [/kimi[-.]?k2/i, 24],
  // NVIDIA's frontier MoE (Nemotron 3 Ultra 550B and the older Ultra 253B).
  [/nemotron[-.](\d+(\.\d+)?[-.])?ultra/i, 25],
  [/glm[-.]?(4\.[5-9]|5)/i, 26],
  [/gemini/i, 28],
  [/claude/i, 30],
  [/gpt-4\.1|gpt-4o/i, 32],
  [/llama[-.]?4|llama-3\.[13]-(70|405)b|nemotron/i, 34],
  [/mistral[-.]?(large|medium)|codestral|devstral/i, 36],
  [/gpt-oss/i, 38],
  [/qwen/i, 40],
  [/llama/i, 50],
  [/mistral|mixtral/i, 52],
  [/gemma|phi/i, 60],
];

const VENDORS: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  "x-ai": "xAI",
  xai: "xAI",
  "meta-llama": "Meta",
  meta: "Meta",
  "deepseek-ai": "DeepSeek",
  deepseek: "DeepSeek",
  qwen: "Qwen",
  moonshotai: "Moonshot",
  "z-ai": "Zhipu",
  thudm: "Zhipu",
  mistralai: "Mistral",
  nvidia: "NVIDIA",
  microsoft: "Microsoft",
  ibm: "IBM",
};

const UPPER = new Set([
  "gpt",
  "glm",
  "qwq",
  "r1",
  "vl",
  "it",
  "ai",
  "oss",
  "moe",
]);

const BRANDS: Record<string, string> = {
  deepseek: "DeepSeek",
  openai: "OpenAI",
  chatgpt: "ChatGPT",
  nemotron: "Nemotron",
  minimax: "MiniMax",
  phi: "Phi",
};

export function prettyModelName(id: string) {
  const base = (id.split("/").pop() ?? id)
    .replace(/:free$/i, "")
    // Versions written with a dash ("sonnet-5-5", "claude-3-5"): 5.5, 3.5.
    .replace(/(^|[-_])(\d{1,2})-(\d{1,2})(?=$|[-_])/g, "$1$2.$3");
  return base
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => {
      if (/^\d+(\.\d+)?[bmkt]$/i.test(word)) return word.toUpperCase();
      if (/^v\d/i.test(word)) return word.toUpperCase();
      if (UPPER.has(word.toLowerCase())) return word.toUpperCase();
      const brand = BRANDS[word.toLowerCase()];
      if (brand) return brand;
      return word[0].toUpperCase() + word.slice(1);
    })
    .join(" ");
}

function vendorOf(id: string, fallback: string) {
  const prefix = id.includes("/") ? id.split("/")[0].toLowerCase() : "";
  if (prefix && VENDORS[prefix]) return VENDORS[prefix];
  if (prefix) return prefix[0].toUpperCase() + prefix.slice(1);
  return fallback;
}

export function familyRank(id: string) {
  for (const [pattern, rank] of FAMILY_RANK) {
    if (pattern.test(id)) return rank;
  }
  return 80;
}

export function isChatModelId(id: string) {
  return !NON_CHAT.test(id);
}

export function isReasoningModelId(id: string) {
  return REASONING.test(id);
}

function num(value: unknown): number | null {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : null;
}

type RawEntry = Record<string, unknown>;

function entries(body: unknown): RawEntry[] {
  if (Array.isArray(body)) return body.filter(isObject);
  if (!isObject(body)) return [];
  for (const key of ["data", "models", "list", "items", "result"]) {
    const value = body[key];
    if (Array.isArray(value)) return value.filter(isObject);
    // One level down, e.g. { data: { list: [...] } }.
    if (isObject(value)) {
      const inner = entries(value);
      if (inner.length) return inner;
    }
  }
  return [];
}

function isObject(value: unknown): value is RawEntry {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function textOutput(entry: RawEntry) {
  const architecture = isObject(entry.architecture) ? entry.architecture : null;
  if (!architecture) return true;
  const outputs = architecture.output_modalities;
  if (Array.isArray(outputs)) return outputs.includes("text");
  const modality = architecture.modality;
  return typeof modality !== "string" || /->.*text/.test(modality);
}

/** One provider's /models body -> gateway models (chat models only). */
export function parseProviderModels(
  provider: Pick<ProviderSpec, "id" | "label" | "freeByDefault">,
  body: unknown,
): GatewayModel[] {
  const seen = new Set<string>();
  const models: GatewayModel[] = [];
  for (const entry of entries(body)) {
    // Lists that mix kinds (chat, image, live audio) name the kind.
    if (typeof entry.type === "string" && entry.type !== "chat") continue;
    // ShortAPI's catalog: an opaque id, the callable name in "model".
    const field =
      provider.id === "shortapi"
        ? (entry.model ?? entry.model_name ?? entry.name)
        : entry.id;
    const id = typeof field === "string" ? field.trim() : "";
    if (!id || seen.has(id) || id.length > 200) continue;
    seen.add(id);
    if (!isChatModelId(id) || !textOutput(entry)) continue;

    let input: number | null = null;
    let output: number | null = null;
    const pricing = isObject(entry.pricing) ? entry.pricing : null;
    if (pricing) {
      const prompt = num(pricing.prompt);
      const completion = num(pricing.completion);
      input = prompt === null ? null : prompt * 1_000_000;
      output = completion === null ? null : completion * 1_000_000;
    }
    if (provider.id === "unorouter") {
      const row = catalogModel(id);
      if (row && !row.chat) continue;
      if (row) {
        input = row.inputPerMillionUsd;
        output = row.outputPerMillionUsd;
      }
    }
    const zeroPriced = input === 0 && output === 0;
    const free =
      Boolean(provider.freeByDefault) || /:free$/i.test(id) || zeroPriced;
    const rawName = typeof entry.name === "string" ? entry.name.trim() : "";
    const name =
      rawName && rawName.length <= 80
        ? rawName.replace(/^[^:]{1,40}:\s*/, "").replace(/\s*\(free\)$/i, "")
        : prettyModelName(id);
    const rank =
      familyRank(id) +
      (free ? 1 : 0) +
      (/(\bmini\b|nano|small|lite|flash|luna|8b|7b|3b|1b|instruct-1b)/i.test(id)
        ? 4
        : 0);
    models.push({
      ref: formatModelRef({ provider: provider.id, model: id }),
      provider: provider.id,
      providerLabel: provider.label,
      id,
      name,
      vendor: vendorOf(id, provider.label),
      free,
      reasoning: isReasoningModelId(id),
      contextLength:
        num(entry.context_length) ??
        num(entry.context_window) ??
        num(entry.max_model_len),
      inputPerMillionUsd: input,
      outputPerMillionUsd: output,
      rank,
    });
  }
  return models;
}

const DEFAULT_BYTEZ_MODELS = [
  "Qwen/Qwen3.8-27B",
  "Qwen/Qwen3-4B",
  "meta-llama/Llama-3.1-8B-Instruct",
  "microsoft/Phi-4-mini-instruct",
  "google/gemma-3-4b-it",
];

/**
 * Bytez models the runtime sync tries with a real question; those that answer
 * become OSIRUS_BYTEZ_MODELS, so the lists only offer what Bytez serves.
 */
export const BYTEZ_CANDIDATES = [
  ...DEFAULT_BYTEZ_MODELS,
  "Qwen/Qwen3.8-27B-FP8",
  "Qwen/Qwen3.8-Flash-Next",
];

function bytezModels(provider: ProviderSpec) {
  const ids = (env.OSIRUS_BYTEZ_MODELS ?? process.env.OSIRUS_BYTEZ_MODELS)
    ?.split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  // "none": the runtime sync found no Bytez model that answers.
  if (ids?.length === 1 && ids[0] === "none") return [];
  return parseProviderModels(
    provider,
    (ids?.length ? ids : DEFAULT_BYTEZ_MODELS).map((id) => ({ id })),
  );
}

type CacheEntry = {
  at: number;
  models: GatewayModel[];
  ok: boolean;
  /** The list's HTTP status when it could not be read (diagnostics). */
  status?: number;
};

const cache = new Map<ProviderId, CacheEntry>();
const inflight = new Map<ProviderId, Promise<CacheEntry>>();
const hidden = new Map<string, number>();
// Providers that refused a paid model for missing credit, until when.
const unfunded = new Map<ProviderId, number>();
/**
 * Providers whose every key was refused (401/403), until when. Live
 * 2026-11-30: an expired key was asked first on every request that routed
 * there and slowed each one down until another provider took over.
 */
const rejected = new Map<ProviderId, number>();

// How each model behaved lately on this instance: failures and time to the
// first token. Routing puts slow or failing models behind the others.
const HEALTH_MS = 10 * 60 * 1000;
const health = new Map<string, { at: number; ok: boolean; ms: number }[]>();

export function noteModelResult(
  ref: string,
  result: { ok: boolean; firstTokenMs: number },
  now = Date.now(),
) {
  const list = (health.get(ref) ?? []).filter(
    (row) => now - row.at < HEALTH_MS,
  );
  list.push({ at: now, ok: result.ok, ms: result.firstTokenMs });
  health.set(ref, list.slice(-12));
  // An answer ends a run of refusals: the next one waits the base time.
  if (result.ok) {
    strikes.delete(ref);
    const group = sharedLimitGroup(ref);
    if (group !== undefined) strikes.delete(group);
  }
}

// A rate-limited model waits out the time its service asked for behind every
// other candidate: Retry-After, or the reset of the window it spent (up to a
// day for a daily allowance). A refusal that names no time waits a base time
// (a UnoRouter free model its documented minute, others half of that),
// doubled for each refusal in a row; one for a spent daily allowance waits
// for the UTC midnight such allowances reset at. A limit several models
// share (OpenRouter's free models) cools all of them at once.
const COOLING_PENALTY = 100;
const cooling = new Map<string, number>();
const strikes = new Map<string, number>();

function coolUntil(key: string, until: number) {
  cooling.set(key, Math.max(cooling.get(key) ?? 0, until));
}

export function noteRateLimit(
  ref: string,
  waitMs: number | undefined,
  now = Date.now(),
  refusal = "",
) {
  const key = (refusalSpentGroup(ref, refusal) && sharedLimitGroup(ref)) || ref;
  const row = strikes.get(key) ?? 0;
  strikes.set(key, row + 1);
  const reported =
    waitMs !== undefined && Number.isFinite(waitMs) && waitMs > 0;
  const base = /^unorouter:.+:free$/.test(ref) ? 60_000 : 30_000;
  const wait = reported
    ? Math.min(waitMs, MAX_REPORTED_WAIT_MS)
    : dailyLimitText(refusal)
      ? untilUtcMidnight(now)
      : escalatedWaitMs(base, row);
  coolUntil(key, now + Math.max(wait, 1_000));
}

/**
 * The limit headers of a successful answer: a window it spent cools the
 * model until the reset, before the next request collects the refusal.
 */
export function noteLimits(ref: string, headers: Headers, now = Date.now()) {
  const wait = spentForMs(readLimitWindows(headers, now));
  if (wait !== undefined && wait > 0) coolUntil(ref, now + wait);
}

function coolingFor(key: string | undefined, now: number) {
  if (key === undefined) return false;
  const until = cooling.get(key);
  if (until === undefined) return false;
  if (until > now) return true;
  cooling.delete(key);
  return false;
}

/** Whether a model is inside the wait its last rate limit asked for. */
export function coolingDown(ref: string, now = Date.now()) {
  return coolingFor(ref, now) || coolingFor(sharedLimitGroup(ref), now);
}

/** Rank penalty for a model that failed or answered slowly in the last minutes. */
export function modelPenalty(ref: string, now = Date.now()) {
  const cool = coolingDown(ref, now) ? COOLING_PENALTY : 0;
  const list = (health.get(ref) ?? []).filter(
    (row) => now - row.at < HEALTH_MS,
  );
  if (!list.length) return cool;
  const failures = list.filter((row) => !row.ok).length;
  const ok = list.filter((row) => row.ok);
  const average = ok.length
    ? ok.reduce((sum, row) => sum + row.ms, 0) / ok.length
    : 0;
  return (
    cool +
    Math.min(failures, 3) * 20 +
    (average > 15_000 ? 20 : average > 8_000 ? 10 : 0)
  );
}

async function fetchList(
  provider: ProviderSpec,
  fetchImpl: typeof fetch,
  now: number,
): Promise<CacheEntry> {
  if (provider.id === "bytez" || !provider.modelsUrl) {
    return {
      at: now,
      models: provider.id === "bytez" ? bytezModels(provider) : [],
      ok: provider.id === "bytez",
    };
  }
  let status: number | undefined;
  for (const key of provider.keys) {
    try {
      const response = await fetchImpl(provider.modelsUrl, {
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: "application/json",
          ...provider.headers,
        },
        cache: "no-store",
        signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
      });
      status = response.status;
      if (!response.ok) continue;
      const models = parseProviderModels(provider, await response.json());
      return { at: now, models, ok: true };
    } catch {
      // next key
    }
  }
  return { at: now, models: [], ok: false, status };
}

/**
 * The chat models a person's own key can call (bring your own key). Not in
 * the shared per-provider cache: the list belongs to that key alone.
 */
export async function listOwnKeyModels(
  provider: ProviderSpec,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<{ ok: boolean; models: GatewayModel[]; status?: number }> {
  const entry = await fetchList(provider, fetchImpl, now);
  return { ok: entry.ok, models: entry.models, status: entry.status };
}

/**
 * A gated provider's measured models, without a list call: only these are
 * offered, so the list (and its rate limit) is needed by the probe alone.
 */
function servedEntry(provider: ProviderSpec, now: number): CacheEntry {
  const prefix = `${provider.id}:`;
  const ids = [...servedModels()]
    .filter((ref) => ref.startsWith(prefix))
    .map((ref) => ref.slice(prefix.length));
  return {
    at: now,
    models: parseProviderModels(
      provider,
      ids.map((id) => (provider.id === "shortapi" ? { model: id } : { id })),
    ),
    ok: true,
  };
}

async function providerModels(
  provider: ProviderSpec,
  fetchImpl: typeof fetch,
  now: number,
): Promise<CacheEntry> {
  const cached = cache.get(provider.id);
  const refresh = () => {
    const running = inflight.get(provider.id);
    if (running) return running;
    const next = fetchList(provider, fetchImpl, now)
      .then((entry) => {
        const previous = cache.get(provider.id);
        // Keep the last good list through a failed refresh, for a while.
        if (!entry.ok && previous?.ok && now - previous.at < STALE_MS) {
          const kept = { ...previous, at: now - FRESH_MS + 60_000 };
          cache.set(provider.id, kept);
          return kept;
        }
        cache.set(provider.id, entry);
        return entry;
      })
      .finally(() => inflight.delete(provider.id));
    inflight.set(provider.id, next);
    return next;
  };
  if (cached && now - cached.at < FRESH_MS) return cached;
  if (cached && cached.ok && now - cached.at < STALE_MS) {
    void refresh().catch(() => undefined);
    return cached;
  }
  return refresh();
}

export type ProviderStatus = {
  id: ProviderId;
  label: string;
  ok: boolean;
  models: number;
  /** The list's HTTP status when it could not be read. */
  status?: number;
};

/** Every chat model the configured keys can call, best first. */
export async function listGatewayModels(options?: {
  fetchImpl?: typeof fetch;
  now?: number;
  /** Gated providers' whole lists, measured or not (the runtime sync's probe). */
  unserved?: boolean;
}): Promise<{ models: GatewayModel[]; providers: ProviderStatus[] }> {
  const now = options?.now ?? Date.now();
  const fetchImpl = options?.fetchImpl ?? fetch;
  await keysReady();
  forgetAfterPoolChange();
  const providers = configuredProviders();
  // OpenRouter's balance (provider-credit.ts): a top-up offers the paid
  // models again, an empty balance withdraws them. Read every ten minutes
  // in the background; a request waits for it only when there is no recent
  // reading at all (the first one on this instance).
  const credit = providers.some((provider) => provider.id === "openrouter")
    ? openRouterCredit(fetchImpl, now).catch(() => null)
    : null;
  // UnoRouter's the same way, with the account's access token.
  const unoCredit = providers.some((provider) => provider.id === "unorouter")
    ? unoRouterCredit(fetchImpl, now).catch(() => null)
    : null;
  const [lists] = await Promise.all([
    Promise.all(
      providers.map((provider) =>
        provider.gated && !options?.unserved
          ? servedEntry(provider, now)
          : providerModels(provider, fetchImpl, now),
      ),
    ),
    knownOpenRouterFunding(now) === null ? credit : null,
    knownUnoRouterFunding(now) === null ? unoCredit : null,
  ]);
  const models: GatewayModel[] = [];
  const status: ProviderStatus[] = [];
  const served = servedModels();
  providers.forEach((provider, index) => {
    const paidBlocked = noCredit(provider.id, now);
    const refused = (rejected.get(provider.id) ?? 0) > now;
    const list = lists[index].models.filter((model) => {
      if (refused) return false;
      if (provider.gated && !options?.unserved && !served.has(model.ref))
        return false;
      if (paidBlocked && !model.free) return false;
      // UnoRouter: only models with a channel that needs no transfer
      // consent (catalog.ts). A pin on another is still described
      // (describeModelRef) for its fallbacks, and never asked (stream.ts).
      if (provider.id === "unorouter" && !unoRouterMayCarry(model.id))
        return false;
      const until = hidden.get(model.ref);
      return !until || until < now;
    });
    models.push(...list);
    status.push({
      id: provider.id,
      label: provider.label,
      ok: lists[index].ok && !refused,
      models: list.length,
      ...(refused
        ? { status: 401 }
        : lists[index].status
          ? { status: lists[index].status }
          : {}),
    });
  });
  models.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.name.localeCompare(b.name) ||
      a.ref.localeCompare(b.ref),
  );
  return { models, providers: status };
}

/**
 * The listed model for a reference. When the provider is configured but its
 * list could not be read, a well-formed reference is accepted as is: the
 * call itself then reports what the provider says.
 */
export async function resolveGatewayModel(
  saved: string,
  options?: { fetchImpl?: typeof fetch },
): Promise<GatewayModel | null> {
  const ref = currentRef(saved);
  const parsed = parseModelRef(ref);
  if (!parsed) return null;
  const { models, providers } = await listGatewayModels(options);
  const listed = models.find((model) => model.ref === ref);
  if (listed) return listed;
  const status = providers.find((provider) => provider.id === parsed.provider);
  const spec = providerById(parsed.provider);
  if (!status || status.ok || !spec) return null;
  return parseProviderModels(spec, [{ id: parsed.model }])[0] ?? null;
}

/**
 * A reference described without its listing: a model hidden for an hour
 * after a 404, or one the list no longer has. Prices are unknown.
 */
export function describeModelRef(saved: string): GatewayModel | null {
  const ref = currentRef(saved);
  const parsed = parseModelRef(ref);
  const spec = parsed ? providerById(parsed.provider) : undefined;
  if (!parsed || !spec) return null;
  return parseProviderModels(spec, [{ id: parsed.model }])[0] ?? null;
}

/**
 * Where the runtime sync's probe starts on the gated gateways: the models
 * measured answering on 2026-10-27 (Kunya) and the strongest ones the other
 * accounts list but need a deposit or plan for. The probe tries these first,
 * then a few more from each list.
 */
export const GATED_SEEDS: Partial<Record<ProviderId, string[]>> = {
  kunya: [
    "claude-sonnet-5-5",
    "gpt-5.4",
    "gemini-3.1-pro",
    "grok-4.7",
    "deepseek-v4-pro",
    "gpt-6-luna",
  ],
  bai: ["claude-sonnet-5.5", "gpt-5.5", "qwen3.8-27b", "kimi-k3.1-pro"],
  aihubmix: ["claude-opus-5-5", "gpt-6.1-sol", "kimi-k3.1-pro-highspeed"],
  shortapi: [
    "anthropic/claude-opus-4.7",
    "openai/gpt-5.5",
    "deepseek/deepseek-v4-pro",
  ],
};

/**
 * Models of gated providers the runtime sync measured answering
 * (OSIRUS_SERVED_MODELS, "provider:model" references; "none" or unset: none).
 */
export function servedModels() {
  const raw = env.OSIRUS_SERVED_MODELS ?? process.env.OSIRUS_SERVED_MODELS;
  return new Set(
    (raw ?? "")
      .split(",")
      .map((ref) => ref.trim())
      .filter((ref) => ref && ref !== "none"),
  );
}

/**
 * Providers without credit for paid models: refused here within the last
 * hour, else OpenRouter's or UnoRouter's live balance (provider-credit.ts),
 * else measured by the runtime sync (OSIRUS_UNFUNDED_PROVIDERS, "none" when all are funded).
 * Their paid models are not offered; free ones stay.
 */
function noCredit(provider: ProviderId, now: number) {
  const until = unfunded.get(provider);
  if (until && until > now) return true;
  if (provider === "openrouter") {
    const funded = knownOpenRouterFunding(now);
    if (funded !== null) return !funded;
  }
  if (provider === "unorouter") {
    const funded = knownUnoRouterFunding(now);
    if (funded !== null) return !funded;
    // The sync's flag was measured on the keys before the switch.
    if (unoRouterOnly()) return false;
  }
  // The sync's flag was measured on the environment's key, not on the one
  // the owner saved in the product since.
  if (poolKey(provider)) return false;
  const measured =
    env.OSIRUS_UNFUNDED_PROVIDERS ?? process.env.OSIRUS_UNFUNDED_PROVIDERS;
  return Boolean(
    measured
      ?.split(",")
      .map((id) => id.trim())
      .includes(provider),
  );
}

/**
 * A call was refused for missing credit: a paid model takes its provider's
 * paid models off the lists for an hour, a free one is hidden by itself.
 */
export function noteNoCredit(ref: string, now = Date.now()) {
  const parsed = parseModelRef(ref);
  if (!parsed) return;
  const listed = cache
    .get(parsed.provider)
    ?.models.find((model) => model.ref === ref);
  if (listed?.free) hideModel(ref, now);
  else unfunded.set(parsed.provider, now + serviceOffMs());
}

/**
 * Every key of a provider was refused (401/403): its models leave the lists
 * for an hour, so requests go straight to a provider that answers. The
 * next list after that hour tries it again (a renewed key is picked up).
 */
export function noteCredentialRejected(provider: string, now = Date.now()) {
  rejected.set(provider as ProviderId, now + serviceOffMs());
}

/**
 * Hide a model the provider said does not exist (404), for an hour; one it
 * refused for a missing transfer consent, for a day (that waits on the
 * account owner, not on the provider).
 */
export function hideModel(ref: string, now = Date.now(), forMs = HIDE_MS) {
  // Never shortened: the gateway's hour after a day's consent refusal.
  hidden.set(ref, Math.max(hidden.get(ref) ?? 0, now + forMs));
}

/** The default model: OSIRUS_DEFAULT_CHAT_MODEL when listed, else the best listed. */
export function pickDefaultModel(
  models: readonly GatewayModel[],
  options: { freeOnly?: boolean; preferReasoning?: boolean } = {},
): GatewayModel | null {
  // UnoRouter alone has no free model worth offering: the free plan's own
  // models are the pool then (billing/config.ts).
  const pool = options.freeOnly
    ? models.filter(
        (model) =>
          model.free ||
          (unoRouterOnly() &&
            (UNOROUTER_FAST as readonly string[]).includes(model.id)),
      )
    : models;
  if (unoRouterOnly()) {
    const lead = leading(
      pool,
      options.freeOnly ? UNOROUTER_FAST : UNOROUTER_TOP,
    );
    if (lead.length) return lead[0];
  }
  const configured = env.OSIRUS_DEFAULT_CHAT_MODEL;
  if (configured) {
    const match = pool.find((model) => model.ref === configured);
    if (match) return match;
  }
  if (options.preferReasoning) {
    const thinker = pool.find((model) => model.reasoning);
    if (thinker) return thinker;
  }
  return pool.find((model) => !model.reasoning) ?? pool[0] ?? null;
}

/** Test hook: forget cached lists and hidden models. */
export function resetGatewayModelCache() {
  cache.clear();
  inflight.clear();
  hidden.clear();
  rejected.clear();
  health.clear();
  cooling.clear();
  strikes.clear();
  unfunded.clear();
  resetProviderCredit();
  resetUnoRouterLanes();
  resetPool();
  seenPool = poolVersion();
}

let seenPool = poolVersion();

/**
 * A key the owner saved or removed changes what a service lists and whether
 * it pays: its list, an "empty balance" and a "refused key" belonged to the
 * key before.
 */
function forgetAfterPoolChange() {
  if (seenPool === poolVersion()) return;
  seenPool = poolVersion();
  cache.clear();
  inflight.clear();
  unfunded.clear();
  rejected.clear();
  resetProviderCredit();
}

/**
 * The id a browser sees for a model: an HMAC of its reference, so the page
 * never learns which service runs it. Stable across instances (same secret).
 */
export function publicModelId(ref: string) {
  const secret =
    env.OSIRUS_CONNECTOR_KEY ??
    env.NEON_AUTH_COOKIE_SECRET ??
    "osirus-public-model-id";
  return `m_${createHmac("sha256", secret).update(ref).digest("base64url").slice(0, 16)}`;
}

/**
 * A model chosen in the browser (public id) or by server code (reference).
 * Null when it is not listed or not well formed.
 */
export async function resolveModelSelection(
  value: string,
  options?: {
    fetchImpl?: typeof fetch;
    /** The person's own-key models (bring your own key), found first. */
    own?: readonly GatewayModel[];
  },
): Promise<GatewayModel | null> {
  const own = options?.own ?? [];
  if (value.startsWith("m_")) {
    const mine = own.find((model) => publicModelId(model.ref) === value);
    if (mine) return mine;
    const { models } = await listGatewayModels(options);
    return models.find((model) => publicModelId(model.ref) === value) ?? null;
  }
  return (
    own.find((model) => model.ref === value) ??
    resolveGatewayModel(value, options)
  );
}

/**
 * What a signed-in customer can fetch. An opaque id and a class.
 * The display name stays on the server: it is not a customer payload.
 */
export type PublicModel = {
  id: string;
  tier: ModelTier;
  free: boolean;
  reasoning: boolean;
  contextLength: number | null;
  /** Answers on the person's own key (bring your own key). */
  own?: true;
};

/** The named UnoRouter models among the given ones, in that order. */
function leading(models: readonly GatewayModel[], ids: readonly string[]) {
  return ids
    .map((id) =>
      models.find((model) => model.provider === "unorouter" && model.id === id),
    )
    .filter((model): model is GatewayModel => Boolean(model));
}

/**
 * The top models a paid plan answers on. Measured 2026-12-25: UnoRouter's
 * paid top models answer on the key in use, while the runtime sync's list of
 * 2026-12-07 still named two free ones, which then led every paid answer.
 * Empty for the free plan, whose list holds none of them but the ids the
 * plan includes, and while the service cannot be paid: its paid models are
 * off the lists then (noCredit).
 */
function paidPlanTop(models: readonly GatewayModel[]) {
  const top = leading(models, UNOROUTER_TOP);
  const included = BILLING_CONFIG.freePlanLimits.allowedModels;
  return top.some((model) => !included.includes(model.id)) ? top : [];
}

/** Each model once, the first time it is named. */
const once = (models: readonly GatewayModel[]) =>
  models.filter(
    (model, at) => models.findIndex((m) => m.ref === model.ref) === at,
  );

/**
 * The quick models: on a paid plan the small paid one, then the free models
 * the runtime sync verified with a chat probe
 * (OSIRUS_FREE_MODEL_PRIMARY/SECONDARY/TERTIARY), in that order, when they
 * are among the given models.
 */
export function verifiedFastModels(models: readonly GatewayModel[]) {
  if (unoRouterOnly()) return leading(models, UNOROUTER_FAST);
  const free = leading(
    models,
    [
      env.OSIRUS_FREE_MODEL_PRIMARY,
      env.OSIRUS_FREE_MODEL_SECONDARY,
      env.OSIRUS_FREE_MODEL_TERTIARY,
    ].filter((id): id is string => Boolean(id)),
  );
  return paidPlanTop(models).length
    ? once([...leading(models, UNOROUTER_FAST), ...free])
    : free;
}

/**
 * The top-class models: a paid plan's own first, then those the runtime sync
 * verified with a real question (OSIRUS_VERIFIED_TOP_MODELS), in that order,
 * when they are among the given models.
 */
export function verifiedTopModels(models: readonly GatewayModel[]) {
  if (unoRouterOnly()) return leading(models, UNOROUTER_TOP);
  const refs = (
    env.OSIRUS_VERIFIED_TOP_MODELS ??
    process.env.OSIRUS_VERIFIED_TOP_MODELS ??
    ""
  )
    .split(",")
    .map((ref) => ref.trim())
    .filter(Boolean);
  return once([
    ...paidPlanTop(models),
    ...refs
      .map((ref) => models.find((model) => model.ref === ref))
      .filter((model): model is GatewayModel => Boolean(model)),
  ]);
}

/**
 * The measured models that lead a class: the probed top models for "top",
 * the probed fast free ones otherwise. One that failed or was slow recently
 * steps back into the ranked list; `reasoning` keeps only thinking models.
 */
export function verifiedLead(
  models: readonly GatewayModel[],
  tier: ModelTier,
  options: { reasoning?: boolean } = {},
) {
  const verified =
    tier === "top" ? verifiedTopModels(models) : verifiedFastModels(models);
  return verified.filter(
    (model) =>
      modelPenalty(model.ref) === 0 && (!options.reasoning || model.reasoning),
  );
}

/**
 * The small paid model the free plan includes, while it answers; empty for
 * a paid plan, which leads with its own top models.
 */
export function freePlanPaid(models: readonly GatewayModel[]) {
  return paidPlanTop(models).length
    ? []
    : leading(models, UNOROUTER_FAST).filter(
        (model) => modelPenalty(model.ref) === 0,
      );
}

/**
 * The safety net right after a class's own lead, ahead of ranked models
 * nobody has measured: every model measured answering, of both classes and
 * healthy on this instance. On the free plan the small paid model it
 * includes goes first: the free ones answer once a minute for all accounts
 * together, and a file question waited 72 s for the next one that answered
 * (production journey 2026-12-25). It costs a fraction of a cent.
 */
export function verifiedBackup(models: readonly GatewayModel[]) {
  return once([
    ...freePlanPaid(models),
    ...verifiedTopModels(models),
    ...verifiedFastModels(models),
  ]).filter((model) => modelPenalty(model.ref) === 0);
}

/** Index of the model's family in FAMILY_RANK; null for an unknown family. */
export function familyOf(id: string) {
  const index = FAMILY_RANK.findIndex(([pattern]) => pattern.test(id));
  return index < 0 ? null : index;
}

/** Families ranked at or after this are old or small: never featured. */
const FEATURED_RANK_LIMIT = 50;

/**
 * The short list a picker shows first (Grok review 2026-11-15: 143 models,
 * some with unknown names, is a wall). The models the runtime sync measured
 * answering, then the best-ranked model of each known family, at most
 * `limit`. Unknown families ("Darksoul") and old ones ("Llama2 70B") stay
 * out; they remain reachable through search and "Alle Modelle".
 */
export function curatedModels(
  models: readonly GatewayModel[],
  options: { limit?: number; keep?: readonly string[] } = {},
): GatewayModel[] {
  const limit = options.limit ?? 10;
  const out: GatewayModel[] = [];
  const names = new Set<string>();
  const families = new Set<number>();
  const key = (name: string) => name.toLowerCase().replace(/[^a-z0-9.]+/g, "");
  const add = (model: GatewayModel) => {
    if (out.length >= limit || names.has(key(model.name))) return;
    out.push(model);
    names.add(key(model.name));
    const family = familyOf(model.id);
    if (family !== null) families.add(family);
  };
  for (const ref of options.keep ?? []) {
    const model = models.find((candidate) => candidate.ref === ref);
    if (model) add(model);
  }
  for (const model of verifiedBackup(models)) add(model);
  const known = models
    .filter(
      (model) =>
        familyOf(model.id) !== null &&
        model.rank < FEATURED_RANK_LIMIT &&
        modelPenalty(model.ref) === 0,
    )
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        Number(a.reasoning) - Number(b.reasoning) ||
        a.ref.localeCompare(b.ref),
    );
  for (const model of known) {
    if (!families.has(familyOf(model.id)!)) add(model);
  }
  // Few families on offer (the free plan): fill with the next best known.
  for (const model of known) add(model);
  return out;
}

/** One entry per model name (the best-ranked copy), as Code's picker lists them. */
export function uniqueByName<T extends { name: string }>(models: readonly T[]) {
  const seen = new Set<string>();
  return models.filter((model) => {
    const key = model.name.toLowerCase().replace(/[^a-z0-9.]+/g, "");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function publicModel(model: GatewayModel): PublicModel {
  return {
    id: publicModelId(model.ref),
    tier: tierOf(model),
    free: model.free,
    reasoning: model.reasoning,
    contextLength: model.contextLength,
    ...(isOwnProviderId(model.provider) ? { own: true as const } : {}),
  };
}

/**
 * The Code picker names the model. The name is the catalog label, never
 * the provider or the reference. Chat, bot cards, SSE and GET /api/models
 * keep using publicModel, which has no name.
 */
export type PublicCodeModel = PublicModel & { name: string };

export function publicCodeModel(model: GatewayModel): PublicCodeModel {
  return { ...publicModel(model), name: model.name };
}
