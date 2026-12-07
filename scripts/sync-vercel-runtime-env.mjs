import { randomBytes } from "node:crypto";
import {
  branchPinnedRows,
  coversTargets,
  FREE_POOL_SENTINEL,
  hasAnyValue,
  MODEL_ROLE_KEYS,
  optionalSecret,
  parseModelPolicy,
  planEnvironmentSync,
  parseTargetList,
  probeChatModel,
  publicSiteOrigin,
  rankFreeModels,
  resolveRoleModel,
  staleTargets,
  SYNC_COMMENT,
  UNOROUTER_KEY_NAMES,
  uncoveredTargets,
  verifiedFreeTiers,
} from "./lib/vercel-env.mjs";

const api = "https://api.vercel.com";

// The Neon Auth base URL is public configuration -- the browser calls it -- not
// a secret. Defaulting it removes a hand-maintained GitHub secret that can
// silently drift from the Neon project; NEON_AUTH_URL still overrides it.
const DEFAULT_NEON_AUTH_URL =
  "https://ep-icy-shadow-b2ea2wve.neonauth.c-6.eu-central-1.aws.neon.tech/neondb/auth";

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} must be configured in GitHub Actions`);
  return value;
}

async function vercelRequest(path, init = {}) {
  const response = await fetch(`${api}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${required("VERCEL_TOKEN")}`,
      "Content-Type": "application/json",
      ...init.headers,
    },
  });
  if (!response.ok) {
    throw new Error(
      `Vercel environment synchronization failed (${response.status})`,
    );
  }
  return response.json();
}

// Model IDs Osirus has previously run successfully (src/lib/models/free.ts).
const KNOWN_FREE_MODELS = ["deepseek-v4-pro-0813:free"];

/**
 * GET /v1/models for one key. Returns the HTTP status and the listed IDs;
 * never prints or returns the key, and never prints a response body.
 */
async function listModels(apiKey) {
  try {
    const response = await fetch("https://api.unorouter.com/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return { status: response.status, ids: new Set() };
    const body = await response.json();
    const models = Array.isArray(body?.data) ? body.data : [];
    return {
      status: response.status,
      ids: new Set(
        models
          .map((model) => (typeof model?.id === "string" ? model.id : null))
          .filter(Boolean),
      ),
    };
  } catch {
    return { status: "network_error", ids: new Set() };
  }
}

/** The public catalog needs no key; failure only loses annotations. */
async function publicCatalog() {
  try {
    const response = await fetch("https://api.unorouter.com/api/pricing", {
      signal: AbortSignal.timeout(15_000),
    });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

const teamId = required("VERCEL_TEAM_ID");
const projectId = required("VERCEL_PROJECT_ID");
const neonAuthUrl = (
  optionalSecret(process.env.NEON_AUTH_URL) ?? DEFAULT_NEON_AUTH_URL
).replace(/\/$/, "");
// All three keys are required and all three are synced to every target.
const unoRouterKeys = UNOROUTER_KEY_NAMES.map((name) => required(name));
const targets = parseTargetList(process.env.OSIRUS_SYNC_TARGET);
const syncGitBranch = process.env.OSIRUS_SYNC_GIT_BRANCH?.trim() || undefined;
const modelPolicy = parseModelPolicy(process.env.OSIRUS_MODEL_POLICY);

// Validate every key by its /v1/models status (label + status only). A key
// problem is reported but does not stop the keys from being synced: the
// runtime's credential failover depends on all three being present.
const listings = [];
for (const [index, key] of unoRouterKeys.entries()) {
  const listing = await listModels(key);
  listings.push(listing);
  const freeCount = [...listing.ids].filter((id) => /:free$/i.test(id)).length;
  console.log(
    `KEY_${index + 1}: /v1/models HTTP ${listing.status}, ${listing.ids.size} models, ${freeCount} free`,
  );
}
const firstValid = listings.find((listing) => listing.ids.size > 0);
const listedIds = firstValid?.ids ?? new Set();
const freeRanked = rankFreeModels(
  listedIds,
  await publicCatalog(),
  KNOWN_FREE_MODELS,
);
const roleModel = firstValid
  ? resolveRoleModel({
      requested: process.env.OSIRUS_PRIMARY_MODEL,
      policy: modelPolicy,
      listedIds,
    })
  : FREE_POOL_SENTINEL;
if (
  process.env.OSIRUS_PRIMARY_MODEL?.trim() &&
  roleModel === FREE_POOL_SENTINEL &&
  modelPolicy === "free-first"
)
  console.log(
    "Notice: OSIRUS_PRIMARY_MODEL is ignored under the free-first policy; every role is set to the verified free-model pool.",
  );
// Tiers are only models that answer as chat models now: /v1/models also
// lists image and embedding models as ":free". One tiny call per probed
// model, on the first key that could list models; a 429 is not retried.
const probeKey = firstValid
  ? unoRouterKeys[listings.indexOf(firstValid)]
  : null;
const { tiers: verifiedTiers, probes } = probeKey
  ? await verifiedFreeTiers({
      ranked: freeRanked,
      probe: (id) =>
        probeChatModel({
          endpoint: "https://api.unorouter.com/v1/chat/completions",
          apiKey: probeKey,
          id,
        }),
    })
  : { tiers: [], probes: [] };
for (const probe of probes)
  console.log(
    `Chat probe ${probe.id}: HTTP ${probe.status} ${probe.category} (${probe.latencyMs} ms)`,
  );
// Only an answer proves a model works. When every probe was rate limited
// (often right after another probe run), the tiers verified last time stay
// in Vercel instead of being replaced by unverified list order.
const freeTiersAnswered = probes.some((probe) => probe.ok);
if (probes.length && !freeTiersAnswered)
  console.log(
    "Notice: no free model answered (rate limited); keeping the free tiers verified last time.",
  );
const [freePrimary, freeSecondary, freeTertiary] = freeTiersAnswered
  ? verifiedTiers
  : [];
console.log(
  `Model policy: ${modelPolicy}; roles: ${roleModel}; free tiers: ${
    [freePrimary, freeSecondary, freeTertiary].filter(Boolean).join(", ") ||
    "none listed"
  }.`,
);

// Probe NVIDIA_API_KEY against the curated Top NVIDIA NIM models.
const nvidiaKey = optionalSecret(process.env.NVIDIA_API_KEY);
const NVIDIA_CANDIDATE_MODELS = [
  "nvidia/llama-3.1-nemotron-ultra-253b-v1",
  "deepseek-ai/deepseek-r1",
  "meta/llama-3.3-70b-instruct",
  "qwen/qwen2.5-coder-32b-instruct",
  "mistralai/mistral-large-2-instruct",
  "google/gemma-2-27b-it",
];
let verifiedNvidiaModels = [];
if (nvidiaKey) {
  for (const id of NVIDIA_CANDIDATE_MODELS) {
    const probe = await probeChatModel({
      endpoint: "https://integrate.api.nvidia.com/v1/chat/completions",
      apiKey: nvidiaKey,
      id,
    });
    console.log(
      `NVIDIA probe ${probe.id}: HTTP ${probe.status} ${probe.category} (${probe.latencyMs} ms)`,
    );
    if (probe.ok || probe.category === "rate_limited") {
      verifiedNvidiaModels.push(id);
    }
  }
  if (verifiedNvidiaModels.length === 0) {
    verifiedNvidiaModels = [...NVIDIA_CANDIDATE_MODELS];
  }
}

const openRouterKey = optionalSecret(process.env.OPENROUTER_API_KEY);
if (openRouterKey) {
  const probe = await probeChatModel({
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    apiKey: openRouterKey,
    id: "meta-llama/llama-3.3-70b-instruct:free",
  });
  console.log(
    `OpenRouter probe: HTTP ${probe.status} ${probe.category} (${probe.latencyMs} ms)`,
  );
}

const bytezKey = optionalSecret(process.env.BYTEZ_API_KEY);
if (bytezKey) {
  console.log("BYTEZ_API_KEY is present and will be synced to Vercel.");
}

const lightningKey = optionalSecret(process.env.LIGHTNING_AI_API_KEY);
// Model gateways whose served models the probe measures (OSIRUS_SERVED_MODELS).
const GATEWAY_KEYS = [
  "KUNYA_API_KEY",
  "BAI_API_KEY",
  "AIHUBMIX_API_KEY",
  "SHORTAPI_API_KEY",
];
for (const key of GATEWAY_KEYS)
  if (optionalSecret(process.env[key]))
    console.log(`${key} is present and will be synced to Vercel.`);
// Sign-ins that use every model without the free plan's limits (the
// operator's own keys). A repository variable, not a secret.
const ownerEmails = optionalSecret(process.env.OSIRUS_OWNER_EMAILS);
// "stripe_issuing": each payment's model share moves into the Stripe Issuing
// balance automatically (src/lib/billing/provider-funding.ts). A repository
// variable; anything else leaves it manual.
const providerFunding =
  process.env.OSIRUS_PROVIDER_FUNDING === "stripe_issuing"
    ? "stripe_issuing"
    : "manual";
// The public origin (custom domain) for canonical URLs, sitemap, Stripe and
// e-mail links; the Search Console token; the sender for confirmations.
// Repository variables, except the Resend key.
const siteOrigin = publicSiteOrigin(process.env.NEXT_PUBLIC_SITE_URL);
if (optionalSecret(process.env.NEXT_PUBLIC_SITE_URL) && !siteOrigin)
  throw new Error(
    "NEXT_PUBLIC_SITE_URL must be an https origin such as https://osirus.example",
  );
const siteVariables = [
  ["NEXT_PUBLIC_SITE_URL", siteOrigin, "plain"],
  ["OSIRUS_PUBLIC_URL", siteOrigin, "plain"],
  [
    "GOOGLE_SITE_VERIFICATION",
    optionalSecret(process.env.GOOGLE_SITE_VERIFICATION),
    "plain",
  ],
  ["OSIRUS_MAIL_FROM", optionalSecret(process.env.OSIRUS_MAIL_FROM), "plain"],
  ["RESEND_API_KEY", optionalSecret(process.env.RESEND_API_KEY), "sensitive"],
].filter(([, value]) => Boolean(value));
for (const [key] of siteVariables)
  console.log(`${key} is present and will be synced to Vercel.`);
if (lightningKey) {
  console.log("LIGHTNING_AI_API_KEY is present and will be synced to Vercel.");
}

// Resolve or provision Stripe plans & prices when STRIPE_SECRET_KEY is configured.
const stripeSecretKey = optionalSecret(process.env.STRIPE_SECRET_KEY);
const stripeWebhookSecret = optionalSecret(process.env.STRIPE_WEBHOOK_SECRET);
const stripePriceVars = {
  STRIPE_PRICE_PRO: optionalSecret(process.env.STRIPE_PRICE_PRO),
  STRIPE_PRICE_DEVELOPER: optionalSecret(process.env.STRIPE_PRICE_DEVELOPER),
  STRIPE_PRICE_ULTRA_100: optionalSecret(process.env.STRIPE_PRICE_ULTRA_100),
  STRIPE_PRICE_ULTRA_200: optionalSecret(process.env.STRIPE_PRICE_ULTRA_200),
};
if (stripeSecretKey) {
  try {
    const { default: Stripe } = await import("stripe");
    const stripe = new Stripe(stripeSecretKey, {
      apiVersion: "2026-09-30.endive",
    });
    const STRIPE_PLANS = [
      { plan: "pro", name: "Osirus Pro", eur: 20, env: "STRIPE_PRICE_PRO" },
      {
        plan: "developer",
        name: "Osirus Developer",
        eur: 50,
        env: "STRIPE_PRICE_DEVELOPER",
      },
      {
        plan: "ultra_100",
        name: "Osirus Ultra 100",
        eur: 100,
        env: "STRIPE_PRICE_ULTRA_100",
      },
      {
        plan: "ultra_200",
        name: "Osirus Ultra 200",
        eur: 200,
        env: "STRIPE_PRICE_ULTRA_200",
      },
    ];
    for (const entry of STRIPE_PLANS) {
      if (stripePriceVars[entry.env]) continue;
      const lookupKey = `osirus_${entry.plan}_monthly_eur`;
      const existingPrices = await stripe.prices.list({
        lookup_keys: [lookupKey],
        limit: 1,
      });
      if (existingPrices.data[0]?.id) {
        stripePriceVars[entry.env] = existingPrices.data[0].id;
        console.log(`${entry.name}: resolved price (${lookupKey})`);
        continue;
      }
      const prodSearch = await stripe.products.search({
        query: `metadata['osirus_plan']:'${entry.plan}'`,
      });
      const product =
        prodSearch.data[0] ??
        (await stripe.products.create({
          name: entry.name,
          metadata: { osirus_plan: entry.plan },
        }));
      const createdPrice = await stripe.prices.create({
        product: product.id,
        currency: "eur",
        unit_amount: entry.eur * 100,
        recurring: { interval: "month" },
        tax_behavior: "inclusive",
        lookup_key: lookupKey,
        metadata: { osirus_plan: entry.plan },
      });
      stripePriceVars[entry.env] = createdPrice.id;
      console.log(`${entry.name}: provisioned price (${lookupKey})`);
    }
  } catch (err) {
    console.warn(
      `Notice: Stripe price auto-provisioning encountered an error: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

const query = new URLSearchParams({ teamId });
const existingResponse = await vercelRequest(
  `/v10/projects/${encodeURIComponent(projectId)}/env?${query}`,
);
const existing = Array.isArray(existingResponse.envs)
  ? existingResponse.envs
  : [];

// DATABASE_URL is owned by the Vercel-Neon integration, which provisions it per
// deployment and scopes preview values to a git branch. GitHub Actions cannot
// read it, and its absence here is not a failure: database availability is
// certified separately by deploying and asserting /api/health runs SELECT 1.
const databaseUrl = optionalSecret(process.env.DATABASE_URL);
const uncoveredDatabaseTargets = uncoveredTargets(
  existing,
  "DATABASE_URL",
  targets,
  syncGitBranch,
);
if (!databaseUrl && uncoveredDatabaseTargets.length > 0) {
  console.warn(
    `Notice: DATABASE_URL is not directly visible for ${uncoveredDatabaseTargets.join(
      ", ",
    )}. This is expected while the Vercel-Neon integration owns it. Not synchronizing it; database health is certified by /api/health on a fresh deployment.`,
  );
}

// A configured-but-blank secret must not stand in for a real one: it would
// leave the app with an empty cookie secret and auth permanently unconfigured.
const cookieSecretFromGitHub = optionalSecret(
  process.env.NEON_AUTH_COOKIE_SECRET,
);
const rotateCookieSecret =
  process.env.OSIRUS_ROTATE_AUTH_COOKIE_SECRET === "true";
const hasCookieSecret = coversTargets(
  existing,
  "NEON_AUTH_COOKIE_SECRET",
  targets,
  syncGitBranch,
);
const hasAnyCookieSecret = hasAnyValue(existing, "NEON_AUTH_COOKIE_SECRET");
if (!hasCookieSecret && hasAnyCookieSecret && !rotateCookieSecret) {
  throw new Error(
    "NEON_AUTH_COOKIE_SECRET is only partially configured in Vercel. Refusing to rotate active sessions; complete the target manually or dispatch with explicit rotation.",
  );
}
const cookieSecret =
  rotateCookieSecret || !hasAnyCookieSecret
    ? (cookieSecretFromGitHub ?? randomBytes(48).toString("base64url"))
    : undefined;

// The scheduler tick secret. Generated once and left alone afterwards:
// replacing it mid-flight would make every scheduled tick fail closed until
// the cron configuration caught up. Never printed, same as the cookie secret.
const schedulerSecretFromGitHub = optionalSecret(
  process.env.OSIRUS_SCHEDULER_SECRET,
);
const hasAnySchedulerSecret = hasAnyValue(existing, "OSIRUS_SCHEDULER_SECRET");
const schedulerSecret =
  schedulerSecretFromGitHub ??
  (hasAnySchedulerSecret ? undefined : randomBytes(48).toString("base64url"));

// The key that encrypts connector credentials (GitHub tokens) at rest.
// Generated once and never rotated by this script: a new key would make every
// stored credential undecryptable. Never printed.
const hasAnyConnectorKey = hasAnyValue(existing, "OSIRUS_CONNECTOR_KEY");
const connectorKey = hasAnyConnectorKey
  ? undefined
  : randomBytes(48).toString("base64url");

const variables = [
  {
    key: "NEON_AUTH_BASE_URL",
    value: neonAuthUrl,
    type: "sensitive",
  },
  {
    key: "NEON_AUTH_JWKS_URL",
    value: `${neonAuthUrl}/.well-known/jwks.json`,
    type: "sensitive",
  },
  {
    key: "UNOROUTER_BASE_URL",
    value: "https://api.unorouter.com/v1/chat/completions",
    type: "plain",
  },
  ...UNOROUTER_KEY_NAMES.map((key, index) => ({
    key,
    value: unoRouterKeys[index],
    type: "sensitive",
  })),
  { key: "OSIRUS_MODEL_POLICY", value: modelPolicy, type: "plain" },
  // Every role is rewritten -- this replaces the old grok-4.6 defaults. The
  // pool sentinel means "verified free-model pool, discovered at runtime".
  ...MODEL_ROLE_KEYS.map((key) => ({ key, value: roleModel, type: "plain" })),
  // Preference hints only; the runtime re-verifies against /v1/models.
  ...[
    ["OSIRUS_FREE_MODEL_PRIMARY", freePrimary],
    ["OSIRUS_FREE_MODEL_SECONDARY", freeSecondary],
    ["OSIRUS_FREE_MODEL_TERTIARY", freeTertiary],
  ]
    .filter(([, value]) => Boolean(value))
    .map(([key, value]) => ({ key, value, type: "plain" })),
  // Top-class models that answered the probe step correctly and in time.
  ...(/^[a-z]+:\S+(,[a-z]+:\S+)*$/.test(
    process.env.OSIRUS_VERIFIED_TOP_MODELS ?? "",
  )
    ? [
        {
          key: "OSIRUS_VERIFIED_TOP_MODELS",
          value: process.env.OSIRUS_VERIFIED_TOP_MODELS,
          type: "plain",
        },
      ]
    : []),
  // Models of the gated gateways (Kunya, B.AI, AIHubMix, ShortAPI) that
  // answered the probe; only these are offered. "none" keeps all of them off.
  ...(/^(none|[a-z]+:[\w.\-/:]+(,[a-z]+:[\w.\-/:]+)*)$/.test(
    process.env.OSIRUS_SERVED_MODELS ?? "",
  )
    ? [
        {
          key: "OSIRUS_SERVED_MODELS",
          value: process.env.OSIRUS_SERVED_MODELS,
          type: "plain",
        },
      ]
    : []),
  // Bytez models that answered the probe (Bytez is too large to list).
  ...(/^[\w.\-/]+(,[\w.\-/]+)*$/.test(process.env.OSIRUS_BYTEZ_MODELS ?? "")
    ? [
        {
          key: "OSIRUS_BYTEZ_MODELS",
          value: process.env.OSIRUS_BYTEZ_MODELS,
          type: "plain",
        },
      ]
    : []),
  // Providers whose paid models the probe found refused for missing credit.
  ...(/^(none|[a-z]+(,[a-z]+)*)$/.test(
    process.env.OSIRUS_UNFUNDED_PROVIDERS ?? "",
  )
    ? [
        {
          key: "OSIRUS_UNFUNDED_PROVIDERS",
          value: process.env.OSIRUS_UNFUNDED_PROVIDERS,
          type: "plain",
        },
      ]
    : []),
  ...(roleModel === "grok-4.6"
    ? [
        {
          key: "OSIRUS_REASONING_EFFORT",
          value: "high",
          type: "plain",
        },
      ]
    : []),
  ...(databaseUrl
    ? [{ key: "DATABASE_URL", value: databaseUrl, type: "sensitive" }]
    : []),
  ...(cookieSecret
    ? [
        {
          key: "NEON_AUTH_COOKIE_SECRET",
          value: cookieSecret,
          type: "sensitive",
        },
      ]
    : []),
  ...(schedulerSecret
    ? [
        {
          key: "OSIRUS_SCHEDULER_SECRET",
          value: schedulerSecret,
          type: "sensitive",
        },
        // Vercel Cron sends `Authorization: Bearer $CRON_SECRET` and cannot
        // set a custom header. Holding the same value under both keys lets the
        // cron authenticate without adding a second credential that would also
        // open the route.
        {
          key: "CRON_SECRET",
          value: schedulerSecret,
          type: "sensitive",
        },
      ]
    : []),
  ...(connectorKey
    ? [
        {
          key: "OSIRUS_CONNECTOR_KEY",
          value: connectorKey,
          type: "sensitive",
        },
      ]
    : []),
  ...(nvidiaKey
    ? [
        {
          key: "NVIDIA_BASE_URL",
          value: "https://integrate.api.nvidia.com/v1/chat/completions",
          type: "plain",
        },
        {
          key: "NVIDIA_API_KEY",
          value: nvidiaKey,
          type: "sensitive",
        },
        {
          key: "OSIRUS_NVIDIA_TOP_MODELS",
          value: verifiedNvidiaModels.join(","),
          type: "plain",
        },
      ]
    : []),
  ...(openRouterKey
    ? [
        {
          key: "OPENROUTER_BASE_URL",
          value: "https://openrouter.ai/api/v1/chat/completions",
          type: "plain",
        },
        {
          key: "OPENROUTER_API_KEY",
          value: openRouterKey,
          type: "sensitive",
        },
      ]
    : []),
  ...(bytezKey
    ? [
        {
          key: "BYTEZ_BASE_URL",
          value: "https://api.bytez.com/models/v2/openai/v1/chat/completions",
          type: "plain",
        },
        {
          key: "BYTEZ_API_KEY",
          value: bytezKey,
          type: "sensitive",
        },
      ]
    : []),
  ...(lightningKey
    ? [
        {
          key: "LIGHTNING_AI_API_KEY",
          value: lightningKey,
          type: "sensitive",
        },
      ]
    : []),
  // Optional model gateways and web search APIs; each is synced only when
  // its secret exists.
  ...[
    ...GATEWAY_KEYS,
    "TAVILY_API_KEY",
    "EXA_API_KEY",
    "FIRECRAWL_API_KEY",
    // The OpenRouter balance (owner overview, low-credit warning).
    "OPENROUTER_MANAGEMENT_KEY",
  ]
    .map((key) => [key, optionalSecret(process.env[key])])
    .filter(([, value]) => Boolean(value))
    .map(([key, value]) => ({ key, value, type: "sensitive" })),
  ...(ownerEmails
    ? [
        {
          key: "OSIRUS_OWNER_EMAILS",
          value: ownerEmails,
          type: "encrypted",
        },
      ]
    : []),
  { key: "OSIRUS_PROVIDER_FUNDING", value: providerFunding, type: "plain" },
  ...siteVariables.map(([key, value, type]) => ({ key, value, type })),
  ...(stripeSecretKey
    ? [
        {
          key: "STRIPE_SECRET_KEY",
          value: stripeSecretKey,
          type: "sensitive",
        },
      ]
    : []),
  ...(stripeWebhookSecret
    ? [
        {
          key: "STRIPE_WEBHOOK_SECRET",
          value: stripeWebhookSecret,
          type: "sensitive",
        },
      ]
    : []),
  ...Object.entries(stripePriceVars)
    .filter(([, value]) => Boolean(value))
    .map(([key, value]) => ({
      key,
      value,
      type: "plain",
    })),
].map((variable) => ({
  ...variable,
  target: targets,
  comment: SYNC_COMMENT,
}));

const syncStartedAt = Date.now() - 60_000; // tolerate clock skew
// Row by row instead of Vercel's upsert, which added a new production row on
// every sync and then refused edits to the duplicated keys (lib/vercel-env
// planEnvironmentSync). Names and counts are printed, never values.
const currentResponse = await vercelRequest(
  `/v10/projects/${encodeURIComponent(projectId)}/env?${query}`,
);
const plan = planEnvironmentSync(
  Array.isArray(currentResponse.envs) ? currentResponse.envs : [],
  variables,
  targets,
);
const upsertQuery = new URLSearchParams({ teamId, upsert: "true" });
const rowPath = (row) =>
  `/v9/projects/${encodeURIComponent(projectId)}/env/${encodeURIComponent(row.id)}?${query}`;
for (const row of plan.remove)
  await vercelRequest(rowPath(row), { method: "DELETE" });
for (const { row, variable } of plan.update) {
  try {
    await vercelRequest(rowPath(row), {
      method: "PATCH",
      body: JSON.stringify({
        value: variable.value,
        comment: variable.comment,
      }),
    });
  } catch (error) {
    throw new Error(
      `${variable.key}: Vercel refused the update (${error instanceof Error ? error.message : String(error)}); a second ${[row.target].flat().join("+")} row this sync did not write may exist`,
    );
  }
}
// Keys without a row; upsert stays as the fallback for a row the listing
// did not return.
if (plan.create.length)
  await vercelRequest(
    `/v10/projects/${encodeURIComponent(projectId)}/env?${upsertQuery}`,
    { method: "POST", body: JSON.stringify(plan.create) },
  );
const removedKeys = [...new Set(plan.remove.map((row) => row.key))];
console.log(
  `Vercel rows: ${plan.update.length} updated, ${plan.create.length} created, ${plan.remove.length} older duplicates removed${removedKeys.length ? ` (${removedKeys.join(", ")})` : ""}.`,
);

// Verify from Vercel itself -- names, targets and timestamps only, never
// values -- that all three keys and every model role now cover every
// requested target.
const afterResponse = await vercelRequest(
  `/v10/projects/${encodeURIComponent(projectId)}/env?${query}`,
);
const afterSync = Array.isArray(afterResponse.envs) ? afterResponse.envs : [];
const verificationFailures = [];
// Every provider and billing key that was sent must now be readable by
// the deployment, not only the UNOROUTER pool.
const sentOptionalKeys = [
  ["NVIDIA_API_KEY", nvidiaKey],
  ["OPENROUTER_API_KEY", openRouterKey],
  ["BYTEZ_API_KEY", bytezKey],
  ["LIGHTNING_AI_API_KEY", lightningKey],
  ...GATEWAY_KEYS.map((key) => [key, optionalSecret(process.env[key])]),
  ["OSIRUS_OWNER_EMAILS", ownerEmails],
  ...siteVariables.map(([key, value]) => [key, value]),
  ["STRIPE_SECRET_KEY", stripeSecretKey],
  ["STRIPE_WEBHOOK_SECRET", stripeWebhookSecret],
]
  .filter(([, value]) => Boolean(value))
  .map(([key]) => key);
for (const key of [
  ...UNOROUTER_KEY_NAMES,
  ...MODEL_ROLE_KEYS,
  "OSIRUS_MODEL_POLICY",
  ...sentOptionalKeys,
]) {
  const missing = uncoveredTargets(afterSync, key, targets, syncGitBranch);
  const stale = staleTargets(
    afterSync,
    key,
    targets,
    syncStartedAt,
    syncGitBranch,
  );
  const pinned = branchPinnedRows(afterSync, key).filter(
    (branch) => branch !== syncGitBranch,
  );
  const states = targets.map((target) => {
    if (missing.includes(target)) return `${target}=MISSING`;
    if (stale.includes(target))
      return `${target}=present (update not confirmed)`;
    return `${target}=synced`;
  });
  console.log(
    `${key}: ${states.join(" ")}${
      pinned.length
        ? ` [${pinned.length} branch-pinned preview row(s) override this for their branches]`
        : ""
    }`,
  );
  if (missing.length) verificationFailures.push(key);
}

console.log(
  `Synchronized ${variables.length} server-only runtime variables to ${targets.join(
    ", ",
  )}.`,
);
console.log(
  "Vercel applies environment changes to NEW deployments only: redeploy production and preview after this sync.",
);
console.log(
  cookieSecret
    ? "Provisioned the Neon Auth cookie secret without printing it."
    : "Preserved the existing Neon Auth cookie secret.",
);
console.log(
  schedulerSecret
    ? "Provisioned the scheduler tick secret without printing it."
    : "Preserved the existing scheduler tick secret.",
);
console.log(
  connectorKey
    ? "Provisioned the connector encryption key without printing it."
    : "Preserved the existing connector encryption key.",
);

if (verificationFailures.length) {
  throw new Error(
    `Vercel does not cover every target for: ${verificationFailures.join(", ")}`,
  );
}
if (!firstValid && !nvidiaKey && !openRouterKey && !bytezKey) {
  throw new Error(
    "No UnoRouter key could list models; keys were synced, but the free-model pool cannot be verified. Run the provider diagnostics workflow.",
  );
}
if (!freePrimary && !nvidiaKey && !openRouterKey && !bytezKey) {
  throw new Error(
    "No listed free model answered a chat probe; Osirus cannot answer without paid credit or another free model.",
  );
}
