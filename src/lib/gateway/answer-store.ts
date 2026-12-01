import "server-only";
import type { ProductIdentity } from "@/lib/auth/bootstrap";
import { queryAs } from "@/lib/db/client";

// The answer cache's second level (migration 036): shared by every server
// instance for a day. The first level (cache.ts) is one instance's memory
// for 30 minutes. A key is answerCacheKey(): workspace, model and the full
// conversation, hashed; a shared key (no workspace) only ever comes from
// sharedAnswerKey() for prompts Osirus wrote itself.

export const ANSWER_CACHE_HOURS = 24;

export type StoredAnswer = {
  text: string;
  reasoning: string;
  modelRef: string;
  modelName: string | null;
};

type Row = {
  answer: string;
  reasoning: string;
  model_ref: string;
  model_name: string | null;
};

export async function loadStoredAnswer(
  identity: ProductIdentity,
  key: string,
  shared = false,
): Promise<StoredAnswer | null> {
  const rows = await queryAs<Row>(
    identity.userId,
    `update osirus.answer_cache
        set hits = hits + 1
      where key = $1
        and expires_at > now()
        and ${shared ? "workspace_id is null" : "workspace_id = $2::uuid"}
      returning answer, reasoning, model_ref, model_name`,
    shared ? [key] : [key, identity.workspaceId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    text: row.answer,
    reasoning: row.reasoning,
    modelRef: row.model_ref,
    modelName: row.model_name,
  };
}

export async function storeAnswerDurably(
  identity: ProductIdentity,
  key: string,
  value: StoredAnswer,
  shared = false,
) {
  if (!value.text.trim()) return;
  await queryAs(
    identity.userId,
    `insert into osirus.answer_cache
       (key, workspace_id, model_ref, model_name, answer, reasoning, expires_at)
     values ($1, $2::uuid, $3, $4, $5, $6,
             now() + make_interval(hours => $7))
     on conflict (key) do update
       set answer = excluded.answer,
           reasoning = excluded.reasoning,
           model_ref = excluded.model_ref,
           model_name = excluded.model_name,
           created_at = now(),
           expires_at = excluded.expires_at`,
    [
      key,
      shared ? null : identity.workspaceId,
      value.modelRef,
      value.modelName,
      value.text.slice(0, 200_000),
      value.reasoning.slice(0, 60_000),
      ANSWER_CACHE_HOURS,
    ],
  );
}
