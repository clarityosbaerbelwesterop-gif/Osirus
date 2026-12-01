import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { ProductIdentity } from "@/lib/auth/bootstrap";
import { queryAs, querySystem } from "@/lib/db/client";

// Personal access tokens for Osirus as an MCP server (migration 037).
// "osk_" + 32 random bytes; only the SHA-256 is stored, the token is shown
// once. A token acts as its person in one workspace.

export const TOKEN_PREFIX = "osk_";
const MAX_TOKENS_PER_PERSON = 10;

export type AccessTokenView = {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
};

export type TokenOwner = {
  identity: ProductIdentity;
  tokenId: string;
  email: string | null;
};

export function hashToken(token: string) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** A well-formed token: the prefix and 43 base64url characters. */
export function looksLikeToken(value: string) {
  return /^osk_[A-Za-z0-9_-]{43}$/.test(value);
}

function view(row: {
  id: string;
  name: string;
  prefix: string;
  created_at: string | Date;
  last_used_at: string | Date | null;
  expires_at: string | Date | null;
}): AccessTokenView {
  const iso = (value: string | Date | null) =>
    value ? new Date(value).toISOString() : null;
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    createdAt: new Date(row.created_at).toISOString(),
    lastUsedAt: iso(row.last_used_at),
    expiresAt: iso(row.expires_at),
  };
}

export class TooManyTokensError extends Error {
  readonly code = "too_many_tokens";
  constructor() {
    super(
      `Du hast schon ${MAX_TOKENS_PER_PERSON} Zugangstokens. Widerrufe eines, das du nicht mehr brauchst.`,
    );
  }
}

/** Makes a token; the returned `token` is the only time it is readable. */
export async function createAccessToken(
  identity: ProductIdentity,
  input: { name: string; expiresInDays?: number | null },
): Promise<AccessTokenView & { token: string }> {
  const active = await queryAs<{ n: number }>(
    identity.userId,
    `select count(*)::int as n from osirus.access_tokens
      where user_id = $1::uuid and revoked_at is null
        and (expires_at is null or expires_at > now())`,
    [identity.userId],
  );
  if ((active[0]?.n ?? 0) >= MAX_TOKENS_PER_PERSON)
    throw new TooManyTokensError();
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const name = input.name.trim().slice(0, 80) || "MCP-Zugang";
  const days =
    input.expiresInDays && input.expiresInDays > 0
      ? Math.min(Math.floor(input.expiresInDays), 3650)
      : null;
  const rows = await queryAs<Parameters<typeof view>[0]>(
    identity.userId,
    `insert into osirus.access_tokens
       (user_id, organization_id, workspace_id, name, token_hash, prefix,
        expires_at)
     values ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6,
             case when $7::int is null then null
                  else now() + make_interval(days => $7::int) end)
     returning id, name, prefix, created_at, last_used_at, expires_at`,
    [
      identity.userId,
      identity.organizationId,
      identity.workspaceId,
      name,
      hashToken(token),
      token.slice(0, 8),
      days,
    ],
  );
  return { ...view(rows[0]!), token };
}

export async function listAccessTokens(
  identity: ProductIdentity,
): Promise<AccessTokenView[]> {
  const rows = await queryAs<Parameters<typeof view>[0]>(
    identity.userId,
    `select id, name, prefix, created_at, last_used_at, expires_at
       from osirus.access_tokens
      where user_id = $1::uuid and workspace_id = $2::uuid
        and revoked_at is null
      order by created_at desc`,
    [identity.userId, identity.workspaceId],
  );
  return rows.map(view);
}

export async function revokeAccessToken(
  identity: ProductIdentity,
  id: string,
): Promise<boolean> {
  const rows = await queryAs<{ id: string }>(
    identity.userId,
    `update osirus.access_tokens
        set revoked_at = now()
      where id = $1::uuid and user_id = $2::uuid and revoked_at is null
      returning id`,
    [id, identity.userId],
  );
  return rows.length > 0;
}

/**
 * The person and workspace a token acts for, or null: unknown, revoked,
 * expired, or its person no longer in the workspace.
 */
export async function authenticateAccessToken(
  token: string,
): Promise<TokenOwner | null> {
  if (!looksLikeToken(token)) return null;
  const rows = await querySystem<{
    id: string;
    user_id: string;
    organization_id: string;
    workspace_id: string;
    workspace_name: string;
    email: string | null;
  }>(
    `update osirus.access_tokens t
        set last_used_at = now()
       from osirus.workspaces w, osirus.users u
      where t.token_hash = $1
        and t.revoked_at is null
        and (t.expires_at is null or t.expires_at > now())
        and w.id = t.workspace_id
        and u.id = t.user_id
        and exists (
          select 1 from osirus.workspace_memberships m
           where m.workspace_id = t.workspace_id and m.user_id = t.user_id
        )
      returning t.id, t.user_id, t.organization_id, t.workspace_id,
                w.name as workspace_name, u.email`,
    [hashToken(token)],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    tokenId: row.id,
    email: row.email,
    identity: {
      userId: row.user_id,
      organizationId: row.organization_id,
      workspaceId: row.workspace_id,
      workspaceName: row.workspace_name,
    },
  };
}
