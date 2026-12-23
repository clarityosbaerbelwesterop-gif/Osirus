import { unoRouterOnly } from "../env";
import snapshot from "./unorouter-catalog.json";
import type { Channel, DataProtection } from "./unorouter-channels";

export type { DataProtection } from "./unorouter-channels";

/**
 * Public UNOROUTER catalog, captured by scripts/sync-unorouter-catalog.mjs
 * from https://api.unorouter.com/api/pricing/catalog (date: capturedAt).
 * Prices are USD per 1 million tokens in that snapshot, on the channels a
 * prompt may take under the model's dataProtection rating. They are not a
 * live quote and they do not say which ids this deployment's key may call.
 */

export type CatalogModel = {
  id: string;
  vendor: string;
  online: boolean;
  chat: boolean;
  inputPerMillionUsd: number | null;
  outputPerMillionUsd: number | null;
  /**
   * UnoRouter's own provider data. 2026-12-23: Claude, GPT, Grok and one
   * Gemini have clean channels; for Kimi, DeepSeek, GLM and Qwen nearly
   * every channel needs a consent.
   */
  dataProtection?: DataProtection | null;
  /** The channels a customer's prompt may take, cheapest first. */
  channels?: readonly Channel[];
};

export const CATALOG_CAPTURED_AT = snapshot.capturedAt;

export const NVIDIA_CATALOG_MODELS: readonly CatalogModel[] = [
  {
    id: "nvidia/llama-3.1-nemotron-ultra-253b-v1",
    vendor: "nvidia",
    online: true,
    chat: true,
    inputPerMillionUsd: 0.6,
    outputPerMillionUsd: 1.8,
  },
  {
    id: "deepseek-ai/deepseek-r1",
    vendor: "nvidia",
    online: true,
    chat: true,
    inputPerMillionUsd: 0.55,
    outputPerMillionUsd: 2.19,
  },
  {
    id: "meta/llama-3.3-70b-instruct",
    vendor: "nvidia",
    online: true,
    chat: true,
    inputPerMillionUsd: 0.2,
    outputPerMillionUsd: 0.4,
  },
  {
    id: "qwen/qwen2.5-coder-32b-instruct",
    vendor: "nvidia",
    online: true,
    chat: true,
    inputPerMillionUsd: 0.18,
    outputPerMillionUsd: 0.36,
  },
  {
    id: "mistralai/mistral-large-2-instruct",
    vendor: "nvidia",
    online: true,
    chat: true,
    inputPerMillionUsd: 0.8,
    outputPerMillionUsd: 2.4,
  },
  {
    id: "google/gemma-2-27b-it",
    vendor: "nvidia",
    online: true,
    chat: true,
    inputPerMillionUsd: 0.15,
    outputPerMillionUsd: 0.3,
  },
];

export const CATALOG_MODELS: readonly CatalogModel[] = [
  ...(snapshot.models as CatalogModel[]),
  ...NVIDIA_CATALOG_MODELS,
];

const BY_ID = new Map(CATALOG_MODELS.map((model) => [model.id, model]));

export function catalogModel(id: string): CatalogModel | null {
  return BY_ID.get(id) ?? null;
}

export function isCatalogModelId(id: string) {
  return BY_ID.has(id);
}

/**
 * Whether customers' prompts may go to this UnoRouter model: some channel
 * of it needs no consent to a transfer to an unsafe third country. A
 * consent the account owner gives covers the owner's own inputs, never a
 * customer's, so "consent" models are not offered, nor models the snapshot
 * does not know (rated again by the sync script). Each call then names one
 * of the allowed channels (gateway/unorouter-lanes.ts).
 *
 * As the only source UnoRouter is not asked for its free models: most train
 * on what they receive, many fail more often than they answer (its own
 * figures, 2026-12-23), and each allows one request a minute per account.
 */
export function unoRouterMayCarry(id: string) {
  if (id.endsWith(":free") && unoRouterOnly()) return false;
  const rating = BY_ID.get(id)?.dataProtection;
  return rating === "clean" || rating === "own-purpose";
}

/**
 * Known to need a transfer consent on every channel. The older runtime
 * client (models/unorouter.ts) refuses these; it asks only ids set in code,
 * not the live list, so an id the snapshot lacks is not refused there.
 */
export function unoRouterNeedsConsent(id: string) {
  return BY_ID.get(id)?.dataProtection === "consent";
}

/** Product UI must not offer these names. They are not UNOROUTER models. */
const RETIRED = new Set(["rouge", "quasnir", "darus"]);

export function isRetiredProductModel(id: string) {
  return RETIRED.has(id.trim().toLowerCase());
}
