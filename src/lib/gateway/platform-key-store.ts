import "server-only";
import { decryptSecret, encryptSecret } from "@/lib/connectors/crypto";
import { querySystem } from "@/lib/db/client";
import { env, serverKeys } from "@/lib/env";
import { poolReady, setPoolKeys } from "@/lib/platform-keys";

// The owner's key pool in the database (migration 048). Rows are read and
// written as the system: callers check that the person is a verified owner
// first (api/owner/model-keys).

const CONTEXT = { purpose: "platform-key" as const, workspaceId: "platform" };

export type PoolKeyRow = {
  service: string;
  last4: string;
  savedAt: string;
  verifiedAt: string | null;
};

/** Every saved key, opened. Null where there is no database to read. */
export async function loadPoolKeys(): Promise<Map<string, string> | null> {
  if (!env.DATABASE_URL) return null;
  const rows = await querySystem<{ service: string; key_sealed: string }>(
    `select service, key_sealed from osirus.platform_keys`,
  );
  const keys = new Map<string, string>();
  for (const row of Array.isArray(rows) ? rows : []) {
    try {
      keys.set(row.service, decryptSecret(row.key_sealed, CONTEXT));
    } catch {
      // Sealed under a key this deployment no longer has: the
      // environment's key for that service applies again.
    }
  }
  return keys;
}

/**
 * Makes the pool current before a model service is chosen. Nothing to await
 * where there is no database, and nothing once the keys are read.
 */
export function keysReady(): Promise<void> | undefined {
  if (!env.DATABASE_URL) return undefined;
  return poolReady(loadPoolKeys);
}

/** UnoRouter's keys as they are now, the owner's pool included. */
export async function currentServerKeys() {
  await keysReady();
  return serverKeys();
}

async function reload() {
  setPoolKeys((await loadPoolKeys()) ?? new Map());
}

export async function listPoolKeys(): Promise<PoolKeyRow[]> {
  if (!env.DATABASE_URL) return [];
  const rows = await querySystem<{
    service: string;
    last4: string;
    saved_at: string | Date;
    verified_at: string | Date | null;
  }>(
    `select service, last4, saved_at, verified_at
       from osirus.platform_keys order by service`,
  );
  return rows.map((row) => ({
    service: row.service,
    last4: row.last4,
    savedAt: new Date(row.saved_at).toISOString(),
    verifiedAt: row.verified_at
      ? new Date(row.verified_at).toISOString()
      : null,
  }));
}

/** Seals and keeps the key in place of the service's earlier one. */
export async function writePoolKey(input: {
  service: string;
  key: string;
  userId: string;
  verified: boolean;
}): Promise<PoolKeyRow> {
  const rows = await querySystem<{
    saved_at: string | Date;
    verified_at: string | Date | null;
  }>(
    `insert into osirus.platform_keys
       (service, key_sealed, last4, saved_by, verified_at)
     values ($1, $2, $3, $4::uuid, case when $5 then now() end)
     on conflict (service) do update
       set key_sealed = excluded.key_sealed,
           last4 = excluded.last4,
           saved_by = excluded.saved_by,
           saved_at = now(),
           verified_at = excluded.verified_at
     returning saved_at, verified_at`,
    [
      input.service,
      encryptSecret(input.key, CONTEXT),
      input.key.slice(-4),
      input.userId,
      input.verified,
    ],
  );
  await reload();
  const row = rows[0]!;
  return {
    service: input.service,
    last4: input.key.slice(-4),
    savedAt: new Date(row.saved_at).toISOString(),
    verifiedAt: row.verified_at
      ? new Date(row.verified_at).toISOString()
      : null,
  };
}

/** Removes the key; the environment's key for the service applies again. */
export async function deletePoolKey(service: string): Promise<boolean> {
  const rows = await querySystem<{ id: string }>(
    `delete from osirus.platform_keys where service = $1 returning id`,
    [service],
  );
  await reload();
  return rows.length > 0;
}
