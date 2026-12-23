// Refresh src/lib/models/unorouter-catalog.json from UnoRouter's public
// catalog: today's prices (USD per million tokens, cheapest channel) and,
// for every chat model, where its channels may send a prompt. No key is
// needed and nothing but model names is sent.
//
//   NODE_USE_ENV_PROXY=1 node scripts/sync-unorouter-catalog.mjs
//
// Each chat model gets its rating and the channels a customer's prompt may
// take (src/lib/models/unorouter-channels.ts). Its price is the cheapest of
// those channels, so a budget is charged what the call costs; the catalog's
// own price is the cheapest channel of all, often one that needs a consent.
import { writeFile } from "node:fs/promises";
import { rateChannels } from "../src/lib/models/unorouter-channels.ts";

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
  let rated = null;
  if (chat) {
    const detail = await get(
      `/api/pricing/catalog/model?model=${encodeURIComponent(id)}`,
    );
    rated = rateChannels(detail);
    await sleep(120);
  }
  const best = rated?.channels[0];
  models.push({
    id,
    vendor: typeof entry.vendor === "string" ? entry.vendor : "Unknown",
    online: entry.online === true,
    chat,
    inputPerMillionUsd: price(best?.input ?? entry.input_price),
    outputPerMillionUsd: price(best?.output ?? entry.output_price),
    ...(rated ? { dataProtection: rated.dataProtection } : {}),
    ...(rated?.channels.length ? { channels: rated.channels } : {}),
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
