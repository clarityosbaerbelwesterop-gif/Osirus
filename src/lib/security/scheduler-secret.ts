import "server-only";
import { timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";

// The shared secret of the scheduled routes.
//
// The platform's own calls cannot set a custom header; what they do set is
// `Authorization: Bearer $CRON_SECRET`. The configuration sync writes the same
// value to CRON_SECRET and OSIRUS_SCHEDULER_SECRET, so both forms carry the
// same secret and neither widens who may call.

const HEADER = "x-osirus-scheduler-secret";
const BEARER = /^Bearer\s+(.+)$/i;

/** What the caller offers as the secret, or null. */
export function suppliedSchedulerSecret(request: Request) {
  return (
    request.headers.get(HEADER) ||
    BEARER.exec(request.headers.get("authorization") ?? "")?.[1] ||
    null
  );
}

/** Always false while no secret is configured. */
export function isSchedulerSecret(supplied: string | null) {
  const expected = env.OSIRUS_SCHEDULER_SECRET;
  if (!expected || !supplied) return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  // timingSafeEqual throws on a length mismatch. Comparing the expected value
  // with itself keeps the work constant so the rejection path does not run
  // measurably faster than the accepting one.
  if (a.length !== b.length) {
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}
