import { AsyncLocalStorage } from "node:async_hooks";
import { env, unoRouterOnly } from "@/lib/env";
import { poolKey } from "@/lib/platform-keys";

// The model gateway: every OpenAI-compatible provider whose key is set.
// A provider without a key is not offered anywhere -- no placeholders.
//
// A model is addressed as "<provider>:<model id>", e.g.
// "openrouter:anthropic/claude-sonnet-4.5" or "nvidia:meta/llama-3.3-70b-instruct".
// Provider ids contain no colon, so the first colon splits the reference
// (model ids such as "...:free" keep theirs).

/**
 * A person's own API keys (bring your own key, migration 038): never set
 * from the environment, only for the requests of the person they belong
 * to (withOwnProviders).
 */
export const OWN_PROVIDER_IDS = [
  "own-openrouter",
  "own-openai",
  "own-anthropic",
  "own-xai",
  "own-google",
] as const;

export type OwnProviderId = (typeof OWN_PROVIDER_IDS)[number];

export const PROVIDER_IDS = [
  "openrouter",
  "nvidia",
  "unorouter",
  "lightning",
  "bytez",
  "kunya",
  "bai",
  "aihubmix",
  "shortapi",
  "groq",
  "cerebras",
  ...OWN_PROVIDER_IDS,
] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

export type ProviderSpec = {
  id: ProviderId;
  label: string;
  /** Full chat completions URL. */
  chatUrl: string;
  /** GET model list URL, or null when the provider has no usable list. */
  modelsUrl: string | null;
  keys: string[];
  /** Extra request headers (attribution). */
  headers?: Record<string, string>;
  /** Every model of this provider costs the operator nothing per call. */
  freeByDefault?: boolean;
  /**
   * The list includes models this account cannot use (a plan or deposit is
   * required): only the models the runtime sync measured answering are
   * offered (OSIRUS_SERVED_MODELS).
   */
  gated?: boolean;
};

const DEFAULTS: Record<ProviderId, string> = {
  openrouter: "https://openrouter.ai/api/v1/chat/completions",
  nvidia: "https://integrate.api.nvidia.com/v1/chat/completions",
  unorouter: "https://api.unorouter.com/v1/chat/completions",
  lightning: "https://lightning.ai/api/v1/chat/completions",
  bytez: "https://api.bytez.com/models/v2/openai/v1/chat/completions",
  kunya: "https://kunya.ai/api/v1/chat/completions",
  bai: "https://api.b.ai/v1/chat/completions",
  aihubmix: "https://aihubmix.com/v1/chat/completions",
  shortapi: "https://api.shortapi.ai/v1/chat/completions",
  groq: "https://api.groq.com/openai/v1/chat/completions",
  cerebras: "https://api.cerebras.ai/v1/chat/completions",
  "own-openrouter": "https://openrouter.ai/api/v1/chat/completions",
  "own-openai": "https://api.openai.com/v1/chat/completions",
  "own-anthropic": "https://api.anthropic.com/v1/chat/completions",
  "own-xai": "https://api.x.ai/v1/chat/completions",
  "own-google":
    "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
};

const LABELS: Record<ProviderId, string> = {
  openrouter: "OpenRouter",
  nvidia: "NVIDIA",
  unorouter: "UnoRouter",
  lightning: "Lightning AI",
  bytez: "Bytez",
  kunya: "Kunya",
  bai: "B.AI",
  aihubmix: "AIHubMix",
  shortapi: "ShortAPI",
  groq: "Groq",
  cerebras: "Cerebras",
  "own-openrouter": "OpenRouter (eigener Schlüssel)",
  "own-openai": "OpenAI (eigener Schlüssel)",
  "own-anthropic": "Anthropic (eigener Schlüssel)",
  "own-xai": "xAI (eigener Schlüssel)",
  "own-google": "Google (eigener Schlüssel)",
};

export function isOwnProviderId(value: string): value is OwnProviderId {
  return (OWN_PROVIDER_IDS as readonly string[]).includes(value);
}

/** The model list of a provider reached with a person's own key. */
export const OWN_MODELS_URL: Record<OwnProviderId, string> = {
  "own-openrouter": "https://openrouter.ai/api/v1/models",
  "own-openai": "https://api.openai.com/v1/models",
  "own-anthropic": "https://api.anthropic.com/v1/models",
  "own-xai": "https://api.x.ai/v1/models",
  "own-google":
    "https://generativelanguage.googleapis.com/v1beta/openai/models",
};

/** A person's own key as a provider, for their requests only. */
export function ownProviderSpec(id: OwnProviderId, key: string): ProviderSpec {
  return {
    id,
    label: LABELS[id],
    chatUrl: DEFAULTS[id],
    modelsUrl: OWN_MODELS_URL[id],
    keys: [key],
    headers:
      id === "own-anthropic"
        ? // Anthropic's own list wants its key header; its OpenAI-compatible
          // chat endpoint takes the Bearer key every request sends.
          { "x-api-key": key, "anthropic-version": "2023-06-01" }
        : id === "own-openrouter"
          ? { "HTTP-Referer": siteUrl(), "X-Title": "Osirus" }
          : undefined,
  };
}

const ownProviders = new AsyncLocalStorage<readonly ProviderSpec[]>();

/**
 * Runs `work` with the person's own keys reachable by providerById, so
 * every model call inside (answers, planners, tools) can use them without
 * threading them through. Nothing outside `work` ever sees them.
 */
export function withOwnProviders<T>(
  specs: readonly ProviderSpec[],
  work: () => T,
): T {
  return ownProviders.run(specs, work);
}

export function currentOwnProviders(): readonly ProviderSpec[] {
  return ownProviders.getStore() ?? [];
}

/** "https://host/v1" or ".../v1/chat/completions" -> the chat completions URL. */
export function chatCompletionsUrl(base: string): string | null {
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const path = url.pathname.replace(/\/+$/, "");
  if (!path.endsWith("/chat/completions")) {
    url.pathname = `${path}/chat/completions`;
  } else {
    url.pathname = path;
  }
  url.search = "";
  url.hash = "";
  return url.toString();
}

/** The sibling GET /models URL of a chat completions URL. */
export function modelsUrlFor(chatUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(chatUrl);
  } catch {
    return null;
  }
  const path = url.pathname.replace(/\/+$/, "");
  if (!path.endsWith("/chat/completions")) return null;
  url.pathname = `${path.slice(0, -"/chat/completions".length)}/models`;
  return url.toString();
}

function unique(values: Array<string | undefined>) {
  return values.filter(
    (value, index, all): value is string =>
      typeof value === "string" &&
      value.trim().length > 0 &&
      all.indexOf(value) === index,
  );
}

function siteUrl() {
  return (
    process.env.NEXT_PUBLIC_SITE_URL ||
    env.OSIRUS_PUBLIC_URL ||
    "https://osirus-ai.com"
  );
}

/**
 * Whether the owner pays per call on a provider that is free by default
 * (OSIRUS_PAID_PROVIDERS, comma-separated ids): its models are then billed
 * like any paid model.
 */
function paidProvider(id: ProviderId) {
  const list = env.OSIRUS_PAID_PROVIDERS ?? process.env.OSIRUS_PAID_PROVIDERS;
  return (list ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .includes(id);
}

function build(
  id: ProviderId,
  base: string | undefined,
  keys: string[],
  extra: Partial<ProviderSpec> = {},
): ProviderSpec | null {
  if (keys.length === 0) return null;
  const chatUrl = chatCompletionsUrl(base ?? DEFAULTS[id]);
  if (!chatUrl) return null;
  return {
    id,
    label: LABELS[id],
    chatUrl,
    modelsUrl: modelsUrlFor(chatUrl),
    keys,
    ...extra,
  };
}

/** The platform's own services: every provider that is not a person's key. */
export type PlatformProviderId = Exclude<ProviderId, OwnProviderId>;

export const PLATFORM_PROVIDER_IDS = PROVIDER_IDS.filter(
  (id): id is PlatformProviderId => !isOwnProviderId(id),
);

/** Every service's spec, with the keys `keysFor` gives it. */
function specs(
  keysFor: (id: PlatformProviderId, fromEnvironment: string[]) => string[],
): Array<ProviderSpec | null> {
  const spec = (
    id: PlatformProviderId,
    base: string | undefined,
    keys: string[],
    extra: Partial<ProviderSpec> = {},
  ) => build(id, base, keysFor(id, keys), extra);
  return [
    spec(
      "openrouter",
      env.OPENROUTER_BASE_URL ?? process.env.OPENROUTER_BASE_URL,
      unique([env.OPENROUTER_API_KEY, process.env.OPENROUTER_API_KEY]),
      { headers: { "HTTP-Referer": siteUrl(), "X-Title": "Osirus" } },
    ),
    spec(
      "nvidia",
      env.NVIDIA_BASE_URL ?? process.env.NVIDIA_BASE_URL,
      unique([
        env.NVIDIA_API_KEY,
        env.NVIDIA_API_KEY_1,
        env.NVIDIA_API_KEY_2,
        env.NVIDIA_API_KEY_3,
        process.env.NVIDIA_API_KEY,
        process.env.NVIDIA_API_KEY_1,
      ]),
      // NVIDIA's API catalog bills trial credits, not money per call.
      { freeByDefault: true },
    ),
    spec(
      "unorouter",
      env.UNOROUTER_BASE_URL ?? process.env.UNOROUTER_BASE_URL,
      unique([
        env.UNOROUTER_API_KEY_1,
        env.UNOROUTER_API_KEY_2,
        env.UNOROUTER_API_KEY_3,
        env.UNOROUTER_API_KEY,
        process.env.UNOROUTER_API_KEY_1,
        process.env.UNOROUTER_API_KEY,
      ]),
    ),
    spec(
      "lightning",
      env.LIGHTNING_BASE_URL ?? process.env.LIGHTNING_BASE_URL,
      unique([env.LIGHTNING_AI_API_KEY, process.env.LIGHTNING_AI_API_KEY]),
    ),
    spec(
      "bytez",
      env.BYTEZ_BASE_URL ?? process.env.BYTEZ_BASE_URL,
      unique([env.BYTEZ_API_KEY, process.env.BYTEZ_API_KEY]),
    ),
    spec(
      "kunya",
      env.KUNYA_BASE_URL ?? process.env.KUNYA_BASE_URL,
      unique([env.KUNYA_API_KEY, process.env.KUNYA_API_KEY]),
      { gated: true },
    ),
    spec(
      "bai",
      env.BAI_BASE_URL ?? process.env.BAI_BASE_URL,
      unique([env.BAI_API_KEY, process.env.BAI_API_KEY]),
      { gated: true },
    ),
    spec(
      "aihubmix",
      env.AIHUBMIX_BASE_URL ?? process.env.AIHUBMIX_BASE_URL,
      unique([env.AIHUBMIX_API_KEY, process.env.AIHUBMIX_API_KEY]),
      { gated: true },
    ),
    spec(
      "shortapi",
      env.SHORTAPI_BASE_URL ?? process.env.SHORTAPI_BASE_URL,
      unique([env.SHORTAPI_API_KEY, process.env.SHORTAPI_API_KEY]),
      // No /models list: its catalog lives at /v1/model/list.
      {
        gated: true,
        modelsUrl: "https://api.shortapi.ai/v1/model/list",
      },
    ),
    // Free allowances whose terms allow serving an application's users
    // (one account each, no key rotation): requests per day and tokens per
    // minute per model, reported in every answer's headers (limits.ts).
    // A paid plan on the same key costs money: the owner sets
    // OSIRUS_PAID_PROVIDERS for it.
    spec(
      "groq",
      env.GROQ_BASE_URL ?? process.env.GROQ_BASE_URL,
      unique([env.GROQ_API_KEY, process.env.GROQ_API_KEY]),
      { freeByDefault: !paidProvider("groq") },
    ),
    spec(
      "cerebras",
      env.CEREBRAS_BASE_URL ?? process.env.CEREBRAS_BASE_URL,
      unique([env.CEREBRAS_API_KEY, process.env.CEREBRAS_API_KEY]),
      { freeByDefault: !paidProvider("cerebras") },
    ),
  ];
}

/**
 * Every provider with at least one key, in display order. A key the owner
 * saved in the product (platform-keys.ts) stands in place of the
 * environment's keys for its service.
 */
export function configuredProviders(): ProviderSpec[] {
  const all = specs((id, fromEnvironment) => {
    const pooled = poolKey(id);
    return pooled ? [pooled] : fromEnvironment;
  });
  const only = unoRouterOnly();
  return all.filter(
    (provider): provider is ProviderSpec =>
      provider !== null && (!only || provider.id === "unorouter"),
  );
}

/** A service with one given key: to check the key before the pool keeps it. */
export function platformSpec(
  id: PlatformProviderId,
  key: string,
): ProviderSpec | null {
  return (
    specs((candidate) => (candidate === id ? [key] : [])).find(
      (spec) => spec?.id === id,
    ) ?? null
  );
}

export function providerById(id: string): ProviderSpec | null {
  if (isOwnProviderId(id))
    return currentOwnProviders().find((provider) => provider.id === id) ?? null;
  return configuredProviders().find((provider) => provider.id === id) ?? null;
}

export function isProviderId(value: string): value is ProviderId {
  return (PROVIDER_IDS as readonly string[]).includes(value);
}

export function providerLabel(id: ProviderId) {
  return LABELS[id];
}

export type ModelRef = { provider: ProviderId; model: string };

/** "nvidia:meta/llama-3.3-70b-instruct" -> { provider, model }; else null. */
export function parseModelRef(ref: string | null | undefined): ModelRef | null {
  if (typeof ref !== "string") return null;
  const trimmed = ref.trim();
  const colon = trimmed.indexOf(":");
  if (colon <= 0) return null;
  const provider = trimmed.slice(0, colon);
  const model = trimmed.slice(colon + 1).trim();
  if (!isProviderId(provider) || !model || model.length > 200) return null;
  return { provider, model };
}

/**
 * The service a recorded model call ran on, for osirus.model_calls.provider:
 * a gateway reference names it; a bare id is UnoRouter's catalog.
 */
export function serviceOfModel(model: string): string {
  return parseModelRef(model)?.provider ?? "unorouter";
}

export function formatModelRef(ref: ModelRef) {
  return `${ref.provider}:${ref.model}`;
}

/** True for a gateway reference, false for a bare UNOROUTER catalog id. */
export function isGatewayRef(value: string | null | undefined) {
  return parseModelRef(value) !== null;
}
