import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { env } from "@/lib/env";

// The key a Code run's agent engine uses for model calls. The engine runs in
// the run's sandbox, where the person can read its configuration, so it never
// holds a provider key: it holds this grant, which names the run, the models
// the run may use and an expiry, signed by the server. The relay
// (/api/relay/v1) checks the signature, the expiry and that the run is still
// active, then calls the providers itself and charges the run's workspace.

const PREFIX = "osr1_";

const grantSchema = z.object({
  runId: z.string().uuid(),
  sessionId: z.string().uuid().nullable(),
  /** The stage the engine works for; its calls are recorded there. */
  stageId: z.string().uuid().nullable(),
  userId: z.string().min(1),
  organizationId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  /** Model refs in order: the run's model, then its fallbacks. */
  chain: z.array(z.string().min(3)).min(1).max(16),
  /** Expiry, epoch seconds. */
  exp: z.number().int().positive(),
});

export type RelayGrant = z.infer<typeof grantSchema>;

/** How long a grant holds; a run's later slices mint a fresh one. */
export const RELAY_GRANT_SECONDS = 2 * 60 * 60;

function signingKey() {
  const secret =
    env.NEON_AUTH_COOKIE_SECRET ??
    process.env.NEON_AUTH_COOKIE_SECRET ??
    env.OSIRUS_SCHEDULER_SECRET;
  if (!secret) throw new Error("relay_not_configured");
  // Its own key, derived: a grant is never valid as anything else.
  return createHmac("sha256", secret).update("osirus-relay-grant-v1").digest();
}

export function mintRelayToken(
  grant: Omit<RelayGrant, "exp"> & { exp?: number },
  now = Date.now(),
) {
  const full = grantSchema.parse({
    ...grant,
    exp: grant.exp ?? Math.floor(now / 1000) + RELAY_GRANT_SECONDS,
  });
  const payload = Buffer.from(JSON.stringify(full)).toString("base64url");
  const signature = createHmac("sha256", signingKey())
    .update(payload)
    .digest("base64url");
  return `${PREFIX}${payload}.${signature}`;
}

/** The grant a token carries, or null when it is forged, broken or expired. */
export function verifyRelayToken(
  token: string,
  now = Date.now(),
): RelayGrant | null {
  if (!token.startsWith(PREFIX)) return null;
  const [payload, signature, ...rest] = token.slice(PREFIX.length).split(".");
  if (!payload || !signature || rest.length) return null;
  const expected = createHmac("sha256", signingKey()).update(payload).digest();
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const grant = grantSchema.safeParse(parsed);
  if (!grant.success) return null;
  if (grant.data.exp * 1000 <= now) return null;
  return grant.data;
}
