// Refresh src/lib/models/unorouter-catalog.json from UnoRouter's public
// catalog: today's prices (USD per million tokens, cheapest channel) and,
// for every chat model, where its channels may send a prompt. No key is
// needed and nothing but model names is sent.
//
//   NODE_USE_ENV_PROXY=1 node scripts/sync-unorouter-catalog.mjs
//
// dataProtection, from /api/pricing/catalog/model's group_providers:
//   "clean"        some channel is outside the unsafe third countries and
//                  keeps nothing of a prompt (prompts: "none")
//   "own-purpose"  the channels outside the unsafe third countries keep or
//                  train on prompts, or do not say (prompts: "unknown")
//   "consent"      every channel sits in a third country without adequate
//                  protection; UnoRouter sends a prompt there only after
//                  the account owner consented (Art. 49(1)(a) GDPR)
//   "unknown"      UnoRouter lists no channel for it (offline)
import { writeFile } from "node:fs/promises";

const API = "https://api.unorouter.com";
const OUT = new URL(
  "../src/lib/models/unorouter-catalog.json",
  import.meta.url,
);
// UnoRouter's docs: send the header even where a route answers without
// one, or a bot challenge may answer HTML instead of JSON.
const HEADERS = { Authorization: "Bearer none", Accept: "application/json" };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function get(path) {
  let status = 0;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const response = await fetch(API + path, { headers: HEADERS });
    status = response.status;
    if (response.ok) return response.json();
    await sleep(1000 * attempt);
  }
  throw new Error(`GET ${path} failed (${status})`);
}

const channelsOf = (groupProviders) =>
  Object.entries(
    Array.isArray(groupProviders)
      ? Object.fromEntries(groupProviders)
      : (groupProviders ?? {}),
  );

export function dataProtection(groupProviders) {
  const channels = channelsOf(groupProviders).map(([, c]) => c);
  if (!channels.length) return "unknown";
  const reachable = channels.filter(
    (c) => c && c.unsafe_third_country === false,
  );
  if (reachable.some((c) => c.prompts === "none")) return "clean";
  return reachable.length ? "own-purpose" : "consent";
}

/**
 * The price on the channels a prompt may take under that rating (the
 * cheapest clean one; for "own-purpose" the cheapest outside the unsafe
 * third countries), so a budget is charged what the call will cost once
 * UnoRouter routes only there. The catalog's own price is the cheapest
 * channel of all, often one that needs a consent. Null: keep the catalog's.
 */
export function compliantPrice(detail, protection) {
  const ratio = Number(detail?.model_ratio);
  const completion = Number(detail?.completion_ratio);
  const groups = detail?.group_ratio ?? {};
  if (!(ratio > 0) || !(completion > 0)) return null;
  const allowed = channelsOf(detail?.group_providers)
    .filter(
      ([, c]) =>
        c?.unsafe_third_country === false &&
        (protection === "clean" ? c.prompts === "none" : true),
    )
    .map(([group]) => Number(groups[group]))
    .filter((value) => value > 0);
  if (!allowed.length) return null;
  const input = ratio * 2 * Math.min(...allowed);
  return { input, output: input * completion };
}

const price = (value) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.round(value * 1e6) / 1e6
    : null;

const catalog = await get("/api/pricing/catalog");
const models = [];
for (const entry of catalog.models ?? []) {
  const id =
    typeof entry.model_name === "string" ? entry.model_name.trim() : "";
  if (!id) continue;
  const chat = entry.chat === true;
  let protection = null;
  let compliant = null;
  if (chat) {
    const detail = await get(
      `/api/pricing/catalog/model?model=${encodeURIComponent(id)}`,
    );
    protection = dataProtection(detail.group_providers);
    if (protection === "clean" || protection === "own-purpose")
      compliant = compliantPrice(detail, protection);
    await sleep(120);
  }
  models.push({
    id,
    vendor: typeof entry.vendor === "string" ? entry.vendor : "Unknown",
    online: entry.online === true,
    chat,
    inputPerMillionUsd: price(compliant ? compliant.input : entry.input_price),
    outputPerMillionUsd: price(
      compliant ? compliant.output : entry.output_price,
    ),
    ...(chat ? { dataProtection: protection } : {}),
  });
}
models.sort((a, b) => a.id.localeCompare(b.id));
const capturedAt = new Date().toISOString().slice(0, 10);
await writeFile(
  OUT,
  `${JSON.stringify(
    {
      capturedAt,
      source: `${API}/api/pricing/catalog`,
      note: "Public catalog snapshot (scripts/sync-unorouter-catalog.mjs). Which ids the deployment key may call is not in this file.",
      models,
    },
    null,
    2,
  )}\n`,
);
const count = (kind) => models.filter((m) => m.dataProtection === kind).length;
console.log(
  `${models.length} models (${models.filter((m) => m.chat).length} chat): clean ${count("clean")}, own-purpose ${count("own-purpose")}, consent ${count("consent")}, unknown ${count("unknown")}`,
);
