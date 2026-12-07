import { env } from "@/lib/env";
import { providerById } from "./providers";

// The OpenRouter credit every paid answer draws from (owner's decision
// 2026-12-02: what customers pay funds the providers, at most
// MODEL_SHARE_OF_NET of it). Read live, so a top-up switches the paid
// models on by itself within minutes (the runtime sync's
// OSIRUS_UNFUNDED_PROVIDERS flag otherwise stays until its next run), and an
// empty balance takes them off before calls start failing. When the balance
// cannot be read, nothing changes: the sync's flag and refused calls decide.

export const CREDITS_URL = "https://openrouter.ai/api/v1/credits";
/** Below this, paid models are not offered: an answer could not be paid. */
export const MIN_FUNDED_USD = 0.5;
/** Read again after ten minutes, in the background. */
const FRESH_MS = 10 * 60 * 1000;
/** A reading decides for half an hour, also while a new one is pending or failed. */
const TRUST_MS = 30 * 60 * 1000;
/** A refusal (4xx) will not change soon; a network error might. */
const REFUSED_MS = 10 * 60 * 1000;
const UNREACHABLE_MS = 60 * 1000;
const TIMEOUT_MS = 3000;

export type ProviderCredit = {
  remainingUsd: number;
  totalUsd: number;
  usedUsd: number;
  checkedAt: number;
};

/** The last attempt (when, and when to try again) and the last good reading. */
let attempt: { at: number; retryMs: number } | null = null;
let lastGood: ProviderCredit | null = null;
let inflight: Promise<ProviderCredit | null> | null = null;

const trusted = (now: number) =>
  lastGood && now - lastGood.checkedAt < TRUST_MS ? lastGood : null;

/**
 * The key that may read the balance: OpenRouter answers GET /credits only
 * for a management key (OPENROUTER_MANAGEMENT_KEY). Without one the
 * inference key is tried; OpenRouter refuses it and the balance reads as
 * unknown, which changes nothing.
 */
function openRouterKey() {
  const management =
    process.env.OPENROUTER_MANAGEMENT_KEY?.trim() ||
    env.OPENROUTER_MANAGEMENT_KEY;
  const spec = providerById("openrouter");
  if (management && spec) {
    try {
      if (new URL(spec.chatUrl).hostname === "openrouter.ai") return management;
    } catch {
      return null;
    }
  }
  if (!spec?.keys[0]) return null;
  try {
    return new URL(spec.chatUrl).hostname === "openrouter.ai"
      ? spec.keys[0]
      : null;
  } catch {
    return null;
  }
}

/** True when there is a balance to read (an OpenRouter key on openrouter.ai). */
export function creditReadable() {
  return openRouterKey() !== null;
}

/**
 * The balance, read at most every ten minutes per instance (after a network
 * error, again after one). A failed read keeps the last good one for half
 * an hour. Null when there is none.
 */
export async function openRouterCredit(
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<ProviderCredit | null> {
  const key = openRouterKey();
  if (!key) return null;
  if (attempt && now - attempt.at < attempt.retryMs) return trusted(now);
  if (inflight) return inflight;
  inflight = (async () => {
    let credit: ProviderCredit | null = null;
    let retryMs = UNREACHABLE_MS;
    try {
      const response = await fetchImpl(CREDITS_URL, {
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status >= 400 && response.status < 500) retryMs = REFUSED_MS;
      if (response.ok) {
        const body = (await response.json()) as {
          data?: { total_credits?: unknown; total_usage?: unknown };
        };
        const total = Number(body?.data?.total_credits);
        const used = Number(body?.data?.total_usage);
        if (
          body?.data?.total_credits != null &&
          body?.data?.total_usage != null &&
          Number.isFinite(total) &&
          Number.isFinite(used)
        ) {
          credit = {
            totalUsd: total,
            usedUsd: used,
            remainingUsd: Math.round((total - used) * 10_000) / 10_000,
            checkedAt: now,
          };
          retryMs = FRESH_MS;
        } else retryMs = REFUSED_MS;
      }
    } catch {
      // Unreachable: asked again in a minute.
    }
    attempt = { at: now, retryMs };
    if (credit) lastGood = credit;
    return trusted(now);
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/**
 * What the last good reading says about paying for a call: true (funded),
 * false (empty), or null when there is none from the last half hour.
 */
export function knownOpenRouterFunding(now = Date.now()): boolean | null {
  const credit = trusted(now);
  return credit ? credit.remainingUsd > MIN_FUNDED_USD : null;
}

/** Days the balance lasts at the spend of the last seven days; null without spend. */
export function daysOfCreditLeft(
  remainingUsd: number,
  spentLastWeekUsd: number,
): number | null {
  if (!(spentLastWeekUsd > 0)) return null;
  return Math.max(0, remainingUsd / (spentLastWeekUsd / 7));
}

/** Test hook. */
export function resetProviderCredit() {
  attempt = null;
  lastGood = null;
  inflight = null;
}
