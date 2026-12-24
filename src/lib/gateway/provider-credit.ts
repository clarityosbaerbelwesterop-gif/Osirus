import { env } from "@/lib/env";
import { poolKey, UNOROUTER_ACCESS } from "@/lib/platform-keys";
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

/** Per balance: the last attempt (when, and when to try again) and the last good reading. */
type Reader = {
  attempt: { at: number; retryMs: number } | null;
  lastGood: ProviderCredit | null;
  inflight: Promise<ProviderCredit | null> | null;
};
const fresh = (): Reader => ({ attempt: null, lastGood: null, inflight: null });
const openRouter = fresh();
const unoRouter = fresh();

const trustedIn = (reader: Reader, now: number) =>
  reader.lastGood && now - reader.lastGood.checkedAt < TRUST_MS
    ? reader.lastGood
    : null;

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
 * One balance read at most every ten minutes per instance (after a network
 * error, again after one). A failed read keeps the last good one for half
 * an hour. Null when there is none.
 */
function readCredit(
  reader: Reader,
  request: () => Promise<Response>,
  parse: (body: unknown, now: number) => ProviderCredit | null,
  now: number,
): Promise<ProviderCredit | null> {
  if (reader.attempt && now - reader.attempt.at < reader.attempt.retryMs)
    return Promise.resolve(trustedIn(reader, now));
  if (reader.inflight) return reader.inflight;
  reader.inflight = (async () => {
    let credit: ProviderCredit | null = null;
    let retryMs = UNREACHABLE_MS;
    try {
      const response = await request();
      if (response.status >= 400 && response.status < 500) retryMs = REFUSED_MS;
      if (response.ok) {
        // A bot challenge answers 200 with HTML: a refusal, not a balance.
        credit = parse(await response.json().catch(() => null), now);
        retryMs = credit ? FRESH_MS : REFUSED_MS;
      }
    } catch {
      // Unreachable: asked again in a minute.
    }
    reader.attempt = { at: now, retryMs };
    if (credit) reader.lastGood = credit;
    return trustedIn(reader, now);
  })().finally(() => {
    reader.inflight = null;
  });
  return reader.inflight;
}

/** OpenRouter's balance (GET /credits, a management key), as readCredit reads it. */
export async function openRouterCredit(
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<ProviderCredit | null> {
  const key = openRouterKey();
  if (!key) return null;
  return readCredit(
    openRouter,
    () =>
      fetchImpl(CREDITS_URL, {
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
    (raw, at) => {
      const body = raw as {
        data?: { total_credits?: unknown; total_usage?: unknown };
      } | null;
      const total = Number(body?.data?.total_credits);
      const used = Number(body?.data?.total_usage);
      if (
        body?.data?.total_credits == null ||
        body?.data?.total_usage == null ||
        !Number.isFinite(total) ||
        !Number.isFinite(used)
      )
        return null;
      return {
        totalUsd: total,
        usedUsd: used,
        remainingUsd: Math.round((total - used) * 10_000) / 10_000,
        checkedAt: at,
      };
    },
    now,
  );
}

/**
 * UnoRouter counts money in quota units: 500,000 are one US dollar
 * (docs: Platform API, "Your balance").
 */
export const UNOROUTER_QUOTA_PER_USD = 500_000;

/**
 * The account route that answers the balance (GET /api/user/self), on the
 * host the gateway already sends UnoRouter calls to, and only when that is
 * UnoRouter's own: the access token can spend money and must not reach a
 * proxy configured in UNOROUTER_BASE_URL.
 */
function unoRouterAccount() {
  const token =
    poolKey(UNOROUTER_ACCESS) ||
    process.env.UNOROUTER_ACCESS_TOKEN?.trim() ||
    env.UNOROUTER_ACCESS_TOKEN;
  const spec = providerById("unorouter");
  if (!token || !spec) return null;
  try {
    const url = new URL(spec.chatUrl);
    if (url.hostname !== "api.unorouter.com") return null;
    return { token, url: `${url.origin}/api/user/self` };
  } catch {
    return null;
  }
}

/** True when UnoRouter's balance can be read (UNOROUTER_ACCESS_TOKEN set). */
export function unoRouterCreditReadable() {
  return unoRouterAccount() !== null;
}

/**
 * UnoRouter's balance: quota is what is left to spend, used_quota the
 * lifetime spend (it only rises). An API key cannot read it, the account's
 * access token can.
 */
export async function unoRouterCredit(
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<ProviderCredit | null> {
  const account = unoRouterAccount();
  if (!account) return null;
  return readCredit(
    unoRouter,
    () =>
      fetchImpl(account.url, {
        headers: {
          Authorization: `Bearer ${account.token}`,
          Accept: "application/json",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
    (raw, at) => {
      const body = raw as {
        success?: unknown;
        data?: { quota?: unknown; used_quota?: unknown };
      } | null;
      if (body?.success !== true || body.data?.quota == null) return null;
      const quota = Number(body.data.quota);
      const used = Number(body.data.used_quota ?? 0);
      if (!Number.isFinite(quota) || !Number.isFinite(used)) return null;
      const remainingUsd =
        Math.round((quota / UNOROUTER_QUOTA_PER_USD) * 10_000) / 10_000;
      const usedUsd =
        Math.round((used / UNOROUTER_QUOTA_PER_USD) * 10_000) / 10_000;
      return {
        remainingUsd,
        usedUsd,
        totalUsd: Math.round((remainingUsd + usedUsd) * 10_000) / 10_000,
        checkedAt: at,
      };
    },
    now,
  );
}

/**
 * What the last good reading says about paying for a call: true (funded),
 * false (empty), or null when there is none from the last half hour.
 */
export function knownOpenRouterFunding(now = Date.now()): boolean | null {
  const credit = trustedIn(openRouter, now);
  return credit ? credit.remainingUsd > MIN_FUNDED_USD : null;
}

/** The same for UnoRouter's balance. */
export function knownUnoRouterFunding(now = Date.now()): boolean | null {
  const credit = trustedIn(unoRouter, now);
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
  Object.assign(openRouter, fresh());
  Object.assign(unoRouter, fresh());
}
