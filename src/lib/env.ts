import { z } from "zod";
import { poolKey } from "./platform-keys";

const schema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  DATABASE_URL: z.string().url().optional(),
  NEON_AUTH_BASE_URL: z.string().url().optional(),
  NEON_AUTH_COOKIE_SECRET: z.string().min(32).optional(),
  NEON_AUTH_JWKS_URL: z.string().url().optional(),
  UNOROUTER_BASE_URL: z.string().url().optional(),
  UNOROUTER_API_KEY_1: z.string().min(1).optional(),
  UNOROUTER_API_KEY_2: z.string().min(1).optional(),
  UNOROUTER_API_KEY_3: z.string().min(1).optional(),
  // The account's access token (UnoRouter Settings > Security > API access):
  // reads the balance and top-ups; an API key cannot. Never sent elsewhere.
  UNOROUTER_ACCESS_TOKEN: z.string().min(1).optional(),
  // Lab fallback pool. UNOROUTER_API_KEY alone is enough. _1/_2/_3 are failover.
  UNOROUTER_API_KEY: z.string().min(1).optional(),
  // NVIDIA NIM OpenAI-compatible API endpoint & key pool.
  NVIDIA_BASE_URL: z.string().url().optional(),
  NVIDIA_API_KEY: z.string().min(1).optional(),
  NVIDIA_API_KEY_1: z.string().min(1).optional(),
  NVIDIA_API_KEY_2: z.string().min(1).optional(),
  NVIDIA_API_KEY_3: z.string().min(1).optional(),
  OSIRUS_NVIDIA_TOP_MODELS: z.string().min(1).max(2000).optional(),
  // OpenRouter & Bytez API endpoints and keys (synced from GitHub Action Secrets).
  OPENROUTER_BASE_URL: z.string().url().optional(),
  OPENROUTER_API_KEY: z.string().min(1).optional(),
  /**
   * OpenRouter management key: reads the account's credit balance
   * (GET /api/v1/credits needs one). Never used for model calls.
   */
  OPENROUTER_MANAGEMENT_KEY: z.string().min(1).optional(),
  /** "stripe_issuing": pass each payment's model share on automatically. */
  OSIRUS_PROVIDER_FUNDING: z.enum(["stripe_issuing", "manual"]).optional(),
  BYTEZ_BASE_URL: z.string().url().optional(),
  BYTEZ_API_KEY: z.string().min(1).optional(),
  // Comma-separated Bytez model ids offered in the pickers (Bytez hosts too
  // many models to list them all).
  OSIRUS_BYTEZ_MODELS: z.string().min(1).max(4000).optional(),
  LIGHTNING_BASE_URL: z.string().url().optional(),
  LIGHTNING_AI_API_KEY: z.string().min(1).optional(),
  // Model gateways whose lists include models the account cannot use (plan or
  // deposit required): only the models the runtime sync measured answering
  // are offered (OSIRUS_SERVED_MODELS, "provider:model" references).
  KUNYA_BASE_URL: z.string().url().optional(),
  KUNYA_API_KEY: z.string().min(1).optional(),
  BAI_BASE_URL: z.string().url().optional(),
  BAI_API_KEY: z.string().min(1).optional(),
  AIHUBMIX_BASE_URL: z.string().url().optional(),
  AIHUBMIX_API_KEY: z.string().min(1).optional(),
  SHORTAPI_BASE_URL: z.string().url().optional(),
  SHORTAPI_API_KEY: z.string().min(1).optional(),
  // Free allowances that allow serving an application's users (one account
  // each): Groq and Cerebras. Free per call unless named in
  // OSIRUS_PAID_PROVIDERS ("groq,cerebras") because the key is on a paid plan.
  GROQ_BASE_URL: z.string().url().optional(),
  GROQ_API_KEY: z.string().min(1).optional(),
  CEREBRAS_BASE_URL: z.string().url().optional(),
  CEREBRAS_API_KEY: z.string().min(1).optional(),
  OSIRUS_PAID_PROVIDERS: z.string().max(200).optional(),
  OSIRUS_SERVED_MODELS: z.string().min(1).max(8000).optional(),
  // Model gateway default for Agents chat: "provider:model". Unset: the best
  // listed model of the configured providers.
  OSIRUS_DEFAULT_CHAT_MODEL: z.string().min(3).max(240).optional(),
  // Comma-separated sign-in emails that use every listed model without the
  // free plan's model lock or the usage windows (the operator's own keys).
  OSIRUS_OWNER_EMAILS: z.string().min(3).max(2000).optional(),
  // Who runs Code on the agent engine (lib/engine): nobody ("off", the
  // default), the owner sign-ins above ("owners"), or everyone ("all").
  // Everyone else -- and any run the engine cannot take -- keeps the loop.
  // Read by engine/flag.ts: any other value is "off" (a typo never stops
  // the app from starting).
  OSIRUS_CODE_ENGINE: z.string().max(20).optional(),
  // Whose bots remember facts about their person (lib/agents/memory-store):
  // the owner sign-ins ("owners", the default), everyone ("all") or nobody
  // ("off"). Everyone only once the privacy policy describes it.
  OSIRUS_BOT_MEMORY: z.string().max(20).optional(),
  LAB_FALLBACK_MODEL_ROUGE: z.string().min(1).optional(),
  LAB_FALLBACK_MODEL_QUASNIR: z.string().min(1).optional(),
  LAB_FALLBACK_MODEL_DARUS: z.string().min(1).optional(),
  LAB_NATIVE_RUNTIME_ONLINE: z.enum(["true", "false"]).optional(),
  LAB_COST_BUDGET_USD: z.string().min(1).optional(),
  OSIRUS_MODEL_FAST: z.string().min(1).optional(),
  OSIRUS_MODEL_STRONG: z.string().min(1).optional(),
  OSIRUS_MODEL_THINKING: z.string().min(1).optional(),
  OSIRUS_MODEL_CODING: z.string().min(1).optional(),
  OSIRUS_MODEL_RESEARCH: z.string().min(1).optional(),
  OSIRUS_MODEL_MATH: z.string().min(1).optional(),
  OSIRUS_MODEL_VERIFY: z.string().min(1).optional(),
  // AES-256-GCM key sealing connector/MCP/webhook credentials at rest. Unset
  // (or shorter than 32 characters) fails closed: every connection reports
  // NOT_CONFIGURED and sealing throws connector_key_not_configured.
  OSIRUS_CONNECTOR_KEY: z.string().min(32).optional(),
  // The key before a rotation: still opens what it sealed, never seals.
  OSIRUS_CONNECTOR_KEY_PREVIOUS: z.string().min(32).optional(),
  // M49: free-model-first by default. "configured-first" tries a configured
  // (possibly paid) role model before the verified free pool.
  OSIRUS_MODEL_POLICY: z
    .enum(["free-first", "configured-first"])
    .default("free-first"),
  // "unorouter": every model comes from UnoRouter and the other services'
  // keys are left alone (owner's decision 2026-12-23). Set together with a
  // funded UnoRouter key; unset, every service with a key is used.
  OSIRUS_MODEL_SOURCE: z.string().max(40).optional(),
  // Preference hints written by the runtime sync from /v1/models. The
  // runtime still discovers and verifies; an unlisted hint is ignored.
  OSIRUS_FREE_MODEL_PRIMARY: z.string().min(1).optional(),
  OSIRUS_FREE_MODEL_SECONDARY: z.string().min(1).optional(),
  OSIRUS_FREE_MODEL_TERTIARY: z.string().min(1).optional(),
  // Comma-separated "provider:model" refs that answered the sync's top-class
  // probe correctly; they lead the top class.
  OSIRUS_VERIFIED_TOP_MODELS: z.string().min(3).max(2000).optional(),
  // Comma-separated providers whose paid models the probe found refused for
  // missing credit ("none": all funded); their paid models are not offered.
  OSIRUS_UNFUNDED_PROVIDERS: z.string().min(1).max(200).optional(),
  // Rouge 1 (M56): the foundation core. Unset means grok-4.6. A different
  // core is a migration decision made on evaluations, never a silent switch.
  ROUGE_CORE_MODEL: z.string().min(1).max(120).optional(),
  // Comma-separated substitute cores, in order, overriding the measured
  // list. Each must be a model the tournament evaluated.
  ROUGE_SUBSTITUTE_CORES: z.string().min(1).max(1000).optional(),
  OSIRUS_REASONING_EFFORT: z
    .enum(["low", "medium", "high", "xhigh"])
    .optional(),
  // Shared secret for POST /api/scheduler/tick. Unset means the scheduler
  // endpoint refuses every request; it is never open when unconfigured.
  OSIRUS_SCHEDULER_SECRET: z.string().min(32).optional(),
  VERCEL_GIT_COMMIT_SHA: z.string().min(1).optional(),
  // Stripe billing (test mode until the owner switches). Unset means the
  // billing routes answer 503 and never call Stripe. Prefer a restricted key
  // (rk_...) over a full secret key.
  STRIPE_SECRET_KEY: z.string().min(1).optional(),
  STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
  /** Signing secret of the endpoint scripts/stripe-setup.mjs created. */
  STRIPE_WEBHOOK_SECRET_MANAGED: z.string().min(1).optional(),
  STRIPE_PRICE_PRO: z.string().min(1).optional(),
  STRIPE_PRICE_DEVELOPER: z.string().min(1).optional(),
  STRIPE_PRICE_ULTRA_100: z.string().min(1).optional(),
  STRIPE_PRICE_ULTRA_200: z.string().min(1).optional(),
  // Public origin for Checkout/Portal return URLs. Unset: the request origin.
  OSIRUS_PUBLIC_URL: z.string().url().optional(),
  // Transactional e-mail (cancellation confirmations). Preferred: SMTP over
  // implicit TLS, e.g. smtps://kuendigung%40osirus-ai.com:APP-PASSWORD@smtp.zoho.eu:465
  // (Zoho Mail EU, no third-country transfer). Alternative: Resend's API.
  // Checked in lib/mail/send.ts, not here, so a typo disables mail instead of
  // the whole app. Unset: no e-mail; the confirmation page is the only copy.
  SMTP_URL: z.string().min(1).optional(),
  RESEND_API_KEY: z.string().min(1).optional(),
  /** Sender, e.g. "Osirus <kuendigung@osirus-ai.com>"; the SMTP account must be allowed to send as it. */
  OSIRUS_MAIL_FROM: z.string().min(3).max(200).optional(),
  // Telephony (Twilio) for the bot phone tool: outbound calls and voice.
  // Unset: the phone tool is not offered to any bot (the catalog stays MCP-only).
  TWILIO_ACCOUNT_SID: z.string().min(1).optional(),
  TWILIO_AUTH_TOKEN: z.string().min(1).optional(),
  /** The Twilio number that places the calls, e.g. "+12025551234". */
  TWILIO_PHONE_NUMBER: z.string().min(1).max(32).optional(),
  /**
   * Optional HTTPS endpoint (your STT->LLM->TTS voice loop) a voice call is
   * bridged to. Unset: calls play a fixed message via TwiML <Say> instead.
   */
  TWILIO_VOICE_WEBHOOK_URL: z.string().url().optional(),
});

// An empty line in a .env file (KEY=) means "not set", not an invalid value.
export const env = schema.parse(
  Object.fromEntries(
    Object.entries(process.env).filter(([, value]) => value !== ""),
  ),
);

/**
 * Whether UnoRouter is the only model source. Never without a key for it:
 * a switch set too early must not leave the product without a model.
 */
export const unoRouterOnly = () =>
  (process.env.OSIRUS_MODEL_SOURCE ?? env.OSIRUS_MODEL_SOURCE)?.trim() ===
    "unorouter" &&
  [
    ...serverKeys(),
    env.UNOROUTER_API_KEY,
    process.env.UNOROUTER_API_KEY_1,
    process.env.UNOROUTER_API_KEY,
  ].some(Boolean);

/**
 * The keys of another service for the older client: the owner's pool key in
 * place of the environment's (platform-keys.ts), none while UnoRouter is the
 * only source.
 */
const unlessUnoRouterOnly = (keys: string[], service: string) => {
  if (unoRouterOnly()) return [];
  const pooled = poolKey(service);
  return pooled ? [pooled] : keys;
};

export const nvidiaKeys = () =>
  unlessUnoRouterOnly(
    [
      env.NVIDIA_API_KEY,
      env.NVIDIA_API_KEY_1,
      env.NVIDIA_API_KEY_2,
      env.NVIDIA_API_KEY_3,
      process.env.NVIDIA_API_KEY,
      process.env.NVIDIA_API_KEY_1,
      process.env.NVIDIA_API_KEY_2,
      process.env.NVIDIA_API_KEY_3,
    ].filter(
      (value, idx, arr): value is string =>
        Boolean(value) && arr.indexOf(value) === idx,
    ),
    "nvidia",
  );

export const openRouterKeys = () =>
  unlessUnoRouterOnly(
    [env.OPENROUTER_API_KEY, process.env.OPENROUTER_API_KEY].filter(
      (value, idx, arr): value is string =>
        Boolean(value) && arr.indexOf(value) === idx,
    ),
    "openrouter",
  );

export const bytezKeys = () =>
  unlessUnoRouterOnly(
    [env.BYTEZ_API_KEY, process.env.BYTEZ_API_KEY].filter(
      (value, idx, arr): value is string =>
        Boolean(value) && arr.indexOf(value) === idx,
    ),
    "bytez",
  );

/** UnoRouter's keys: the owner's pool key, else the environment's. */
export const serverKeys = () => {
  const pooled = poolKey("unorouter");
  return pooled
    ? [pooled]
    : [
        env.UNOROUTER_API_KEY_1,
        env.UNOROUTER_API_KEY_2,
        env.UNOROUTER_API_KEY_3,
      ].filter((value): value is string => Boolean(value));
};
