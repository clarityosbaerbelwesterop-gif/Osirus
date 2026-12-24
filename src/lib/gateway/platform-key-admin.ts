import "server-only";
import { UNOROUTER_ACCESS } from "@/lib/platform-keys";
import { listOwnKeyModels } from "./models";
import { writePoolKey, type PoolKeyRow } from "./platform-key-store";
import {
  PLATFORM_PROVIDER_IDS,
  platformSpec,
  type PlatformProviderId,
} from "./providers";

// What an owner may save in the key pool, and the check a key passes before
// it is kept: the service itself has to accept it.

export const POOL_SERVICES = [
  ...PLATFORM_PROVIDER_IDS,
  UNOROUTER_ACCESS,
] as const;
export type PoolService = PlatformProviderId | typeof UNOROUTER_ACCESS;

export function isPoolService(value: string): value is PoolService {
  return (POOL_SERVICES as readonly string[]).includes(value);
}

export class PoolKeyRejectedError extends Error {
  readonly code = "key_rejected";
  constructor(status?: number) {
    super(
      status === 401 || status === 403
        ? "Der Dienst hat den Schlüssel abgelehnt. Prüfe ihn und versuche es erneut."
        : "Der Dienst war mit diesem Schlüssel nicht erreichbar. Prüfe ihn und versuche es erneut.",
    );
  }
}

const ACCOUNT_URL = "https://api.unorouter.com/api/user/self";
const CHECK_TIMEOUT_MS = 8_000;

type Check =
  | { ok: true; verified: boolean; models: number | null }
  | { ok: false; status?: number };

/** Asks the service whether it accepts the key. The key goes nowhere else. */
export async function checkPoolKey(
  service: PoolService,
  key: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Check> {
  if (service === UNOROUTER_ACCESS) {
    try {
      const response = await fetchImpl(ACCOUNT_URL, {
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
      const body = response.ok
        ? ((await response.json().catch(() => null)) as {
            success?: unknown;
          } | null)
        : null;
      return body?.success === true
        ? { ok: true, verified: true, models: null }
        : { ok: false, status: response.ok ? 401 : response.status };
    } catch {
      return { ok: false };
    }
  }
  const spec = platformSpec(service, key);
  if (!spec) return { ok: false };
  // A service without a model list cannot say whether the key is good: it
  // is kept unverified, and its first call shows.
  if (!spec.modelsUrl || service === "bytez")
    return { ok: true, verified: false, models: null };
  const listed = await listOwnKeyModels(spec, fetchImpl);
  return listed.ok
    ? { ok: true, verified: true, models: listed.models.length }
    : { ok: false, status: listed.status };
}

/** Checks the key with its service, then seals it into the pool. */
export async function savePoolKey(
  input: { service: PoolService; key: string; userId: string },
  fetchImpl: typeof fetch = fetch,
): Promise<PoolKeyRow & { models: number | null }> {
  const key = input.key.trim();
  const check = await checkPoolKey(input.service, key, fetchImpl);
  if (!check.ok) throw new PoolKeyRejectedError(check.status);
  const row = await writePoolKey({
    service: input.service,
    key,
    userId: input.userId,
    verified: check.verified,
  });
  return { ...row, models: check.models };
}
