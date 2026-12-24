// The owner's key pool (migration 048): keys for the model services, saved
// in the product by the owner instead of in the deployment's environment.
// A key saved here stands in place of the environment's keys for its
// service, on every instance within a minute and without a deployment.
//
// This file only holds what was last read. It imports nothing, so env.ts
// and the gateway can both ask it; the database side is
// gateway/platform-key-store.ts, which hands its loader to poolReady.

/** UnoRouter's account token, which reads the balance; no model service. */
export const UNOROUTER_ACCESS = "unorouter-access";

export type PoolLoader = () => Promise<ReadonlyMap<string, string> | null>;

const FRESH_MS = 60_000;
/** After a failed reading the last known keys stand for this long. */
const RETRY_MS = 10_000;
/** A request waits for the first reading on an instance at most this long. */
const FIRST_READ_MS = 2_500;

let keys: ReadonlyMap<string, string> = new Map();
let nextReadAt = 0;
let read = false;
let reading: Promise<void> | null = null;
let version = 0;

/** The owner's key for a service, or null: the environment's keys apply. */
export function poolKey(service: string): string | null {
  return keys.get(service) ?? null;
}

/** Goes up whenever the pool's contents change (lists and marks are stale). */
export function poolVersion() {
  return version;
}

function same(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>) {
  if (a.size !== b.size) return false;
  for (const [service, key] of a) if (b.get(service) !== key) return false;
  return true;
}

/** What the pool holds now: after a save or removal, and in tests. */
export function setPoolKeys(
  next: ReadonlyMap<string, string>,
  now = Date.now(),
) {
  if (!same(keys, next)) version += 1;
  keys = new Map(next);
  read = true;
  nextReadAt = now + FRESH_MS;
}

async function refresh(load: PoolLoader, now: number) {
  try {
    const next = await load();
    // null: nothing to read from (no database here). Not an error.
    if (next) setPoolKeys(next, now);
    else {
      read = true;
      nextReadAt = now + FRESH_MS;
    }
  } catch {
    // Unreadable (the database, a migration not yet applied): what was last
    // read stands, and no later request waits for the next try.
    read = true;
    nextReadAt = now + RETRY_MS;
  }
}

/**
 * Makes the pool current before a model service is chosen. Only the first
 * call on an instance has something to wait for (briefly); after that the
 * keys are refreshed in the background once a minute and a caller gets
 * nothing to await, so a request is not delayed by a single tick.
 */
export function poolReady(
  load: PoolLoader,
  now = Date.now(),
): Promise<void> | undefined {
  if (now < nextReadAt) return undefined;
  reading ??= refresh(load, now).finally(() => {
    reading = null;
  });
  if (read) return undefined;
  const first = reading;
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, FIRST_READ_MS);
    void first.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Test hook. */
export function resetPool() {
  keys = new Map();
  nextReadAt = 0;
  read = false;
  reading = null;
}
