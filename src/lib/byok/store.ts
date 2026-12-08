import "server-only";
import type { ProductIdentity } from "@/lib/auth/bootstrap";
import { decryptSecret, encryptSecret } from "@/lib/connectors/crypto";
import { queryAs } from "@/lib/db/client";
import { listOwnKeyModels, type GatewayModel } from "@/lib/gateway/models";
import {
  isOwnProviderId,
  OWN_PROVIDER_IDS,
  ownProviderSpec,
  parseModelRef,
  providerLabel,
  withOwnProviders,
  type OwnProviderId,
  type ProviderSpec,
} from "@/lib/gateway/providers";

// Bring your own key (migration 038). A person on a paid plan stores their
// own API key for a provider; their answers then run on it, billed by the
// provider, and count nothing against their Osirus quota.

export type OwnKeyView = {
  provider: OwnProviderId;
  label: string;
  last4: string;
  createdAt: string;
  verifiedAt: string | null;
  lastUsedAt: string | null;
};

/** Whose keys: a request's person, or the owner of a background run. */
type KeyOwner = Pick<ProductIdentity, "userId" | "workspaceId">;

const context = (identity: KeyOwner) => ({
  purpose: "provider-key" as const,
  workspaceId: identity.workspaceId,
});

export class OwnKeyRejectedError extends Error {
  readonly code = "key_rejected";
  constructor(status?: number) {
    super(
      status === 401 || status === 403
        ? "Der Anbieter hat den Schlüssel abgelehnt. Prüfe ihn und versuche es erneut."
        : "Der Anbieter war mit diesem Schlüssel nicht erreichbar. Prüfe ihn und versuche es erneut.",
    );
  }
}

/** Checks the key against the provider's model list, then seals and keeps it. */
export async function saveOwnKey(
  identity: ProductIdentity,
  provider: OwnProviderId,
  key: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OwnKeyView & { models: number }> {
  const trimmed = key.trim();
  const listed = await listOwnKeyModels(
    ownProviderSpec(provider, trimmed),
    fetchImpl,
  );
  if (!listed.ok) throw new OwnKeyRejectedError(listed.status);
  const rows = await queryAs<{
    created_at: string | Date;
    verified_at: string | Date | null;
    last_used_at: string | Date | null;
  }>(
    identity.userId,
    `insert into osirus.provider_keys
       (user_id, workspace_id, provider, key_sealed, last4, verified_at)
     values ($1::uuid, $2::uuid, $3, $4, $5, now())
     on conflict (user_id, workspace_id, provider) do update
       set key_sealed = excluded.key_sealed,
           last4 = excluded.last4,
           verified_at = now(),
           created_at = now(),
           last_used_at = null
     returning created_at, verified_at, last_used_at`,
    [
      identity.userId,
      identity.workspaceId,
      provider,
      encryptSecret(trimmed, context(identity)),
      trimmed.slice(-4),
    ],
  );
  const row = rows[0]!;
  return {
    provider,
    label: providerLabel(provider),
    last4: trimmed.slice(-4),
    createdAt: new Date(row.created_at).toISOString(),
    verifiedAt: row.verified_at
      ? new Date(row.verified_at).toISOString()
      : null,
    lastUsedAt: null,
    models: listed.models.length,
  };
}

export async function listOwnKeys(
  identity: ProductIdentity,
): Promise<OwnKeyView[]> {
  const rows = await queryAs<{
    provider: string;
    last4: string;
    created_at: string | Date;
    verified_at: string | Date | null;
    last_used_at: string | Date | null;
  }>(
    identity.userId,
    `select provider, last4, created_at, verified_at, last_used_at
       from osirus.provider_keys
      where user_id = $1::uuid and workspace_id = $2::uuid
      order by created_at`,
    [identity.userId, identity.workspaceId],
  );
  const iso = (value: string | Date | null) =>
    value ? new Date(value).toISOString() : null;
  return rows
    .filter((row) => isOwnProviderId(row.provider))
    .map((row) => ({
      provider: row.provider as OwnProviderId,
      label: providerLabel(row.provider as OwnProviderId),
      last4: row.last4,
      createdAt: new Date(row.created_at).toISOString(),
      verifiedAt: iso(row.verified_at),
      lastUsedAt: iso(row.last_used_at),
    }));
}

export async function deleteOwnKey(
  identity: ProductIdentity,
  provider: OwnProviderId,
): Promise<boolean> {
  const rows = await queryAs<{ id: string }>(
    identity.userId,
    `delete from osirus.provider_keys
      where user_id = $1::uuid and workspace_id = $2::uuid and provider = $3
      returning id`,
    [identity.userId, identity.workspaceId, provider],
  );
  return rows.length > 0;
}

/** The person's keys as providers for this request; a key that will not open is left out. */
export async function ownProviderSpecs(
  identity: KeyOwner,
): Promise<ProviderSpec[]> {
  const rows = await queryAs<{ provider: string; key_sealed: string }>(
    identity.userId,
    `select provider, key_sealed from osirus.provider_keys
      where user_id = $1::uuid and workspace_id = $2::uuid`,
    [identity.userId, identity.workspaceId],
  ).catch(() => []);
  const specs: ProviderSpec[] = [];
  for (const row of rows) {
    if (!isOwnProviderId(row.provider)) continue;
    try {
      specs.push(
        ownProviderSpec(
          row.provider,
          decryptSecret(row.key_sealed, context(identity)),
        ),
      );
    } catch {
      // Sealed under a key this deployment no longer has.
    }
  }
  return specs;
}

const MODEL_TTL_MS = 10 * 60 * 1000;
const modelCache = new Map<string, { at: number; models: GatewayModel[] }>();

/** The chat models the person's own keys reach, best first; cached ten minutes. */
export async function ownKeyModels(
  identity: KeyOwner,
  specs: readonly ProviderSpec[],
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<GatewayModel[]> {
  const lists = await Promise.all(
    specs.map(async (spec) => {
      const cacheKey = `${identity.userId}:${identity.workspaceId}:${spec.id}:${spec.keys[0]?.slice(-6)}`;
      const cached = modelCache.get(cacheKey);
      if (cached && now - cached.at < MODEL_TTL_MS) return cached.models;
      const listed = await listOwnKeyModels(spec, fetchImpl, now).catch(() => ({
        ok: false,
        models: [] as GatewayModel[],
      }));
      // Their own key: whatever it reaches is theirs to use, never "free"
      // in Osirus' sense and never charged to the quota.
      const models = listed.models.map((model) => ({ ...model, free: false }));
      if (listed.ok) modelCache.set(cacheKey, { at: now, models });
      return models;
    }),
  );
  return lists
    .flat()
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
}

/**
 * Runs `work` with the person's own keys reachable when a run is pinned to
 * one of their own-key models, so a Code run's background slices call it
 * the way the chat does (billed by their provider, nothing on the quota).
 * Any other run is left as it is.
 */
export async function withRunOwnKeys<T>(
  identity: KeyOwner,
  pinnedModel: string | null | undefined,
  work: () => Promise<T>,
): Promise<T> {
  const provider = pinnedModel ? parseModelRef(pinnedModel)?.provider : null;
  if (!provider || !isOwnProviderId(provider)) return work();
  const specs = await ownProviderSpecs(identity).catch(() => []);
  return withOwnProviders(specs, work);
}

/** Notes that the person's key answered, for "zuletzt genutzt". */
export async function touchOwnKey(
  identity: ProductIdentity,
  provider: OwnProviderId,
) {
  await queryAs(
    identity.userId,
    `update osirus.provider_keys set last_used_at = now()
      where user_id = $1::uuid and workspace_id = $2::uuid and provider = $3`,
    [identity.userId, identity.workspaceId, provider],
  ).catch(() => undefined);
}

export function resetOwnKeyModelCache() {
  modelCache.clear();
}

export { OWN_PROVIDER_IDS };
