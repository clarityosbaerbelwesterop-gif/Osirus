import { queryAs } from "../db/client";
import type { SandboxFile } from "../sandbox/driver";
import type { WorkFile } from "./work-files";

// What cloud agents left behind, in the database (migration 049): one set
// per agent, that of its last run. The next run begins with it, and the
// person downloads from it. Deleted after 30 days (lib/privacy/retention.ts).

/** All of a person's agents together; the oldest go first. */
const PERSON_BYTES = 100_000_000;
const DEMO_PERSON_BYTES = 20_000_000;
/** One statement's share of the content, in bytes before base64. */
const BATCH_BYTES = 4_000_000;

const MEDIA_TYPES: Record<string, string> = {
  csv: "text/csv",
  css: "text/css",
  gif: "image/gif",
  html: "text/html",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  json: "application/json",
  md: "text/markdown",
  pdf: "application/pdf",
  png: "image/png",
  svg: "image/svg+xml",
  txt: "text/plain",
  webp: "image/webp",
  xml: "application/xml",
  zip: "application/zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

function mediaType(file: WorkFile) {
  if (file.role === "changes") return "text/x-diff";
  const extension = /\.([a-z0-9]+)$/i.exec(file.path)?.[1]?.toLowerCase();
  const known = extension ? MEDIA_TYPES[extension] : undefined;
  if (known) return known;
  return file.content.includes(0) ? "application/octet-stream" : "text/plain";
}

function* batches<T>(items: T[], size: (item: T) => number) {
  let batch: T[] = [];
  let total = 0;
  for (const item of items) {
    if (batch.length && total + size(item) > BATCH_BYTES) {
      yield batch;
      batch = [];
      total = 0;
    }
    batch.push(item);
    total += size(item);
  }
  if (batch.length) yield batch;
}

/**
 * Keep a run's work. The rows of earlier runs go only after the new ones are
 * there, and the agent says "kept" last: cut in between, it is done again.
 */
export async function saveWork(
  userId: string,
  input: {
    cloudAgentId: string;
    runId: string;
    demo: boolean;
    files: WorkFile[];
    keepOlder: boolean;
    pullRequest: { url: string; branch: string } | null;
  },
) {
  for (const batch of batches(input.files, (file) => file.content.length))
    await queryAs(
      userId,
      `insert into osirus.cloud_agent_files
         (organization_id, workspace_id, user_id, cloud_agent_id, run_id,
          role, path, media_type, bytes, content_base64)
       select c.organization_id, c.workspace_id, c.user_id, c.id, $2::uuid,
              f.role, f.path, f.media_type, f.bytes, f.content
         from osirus.cloud_agents c,
              unnest($4::text[], $5::text[], $6::text[], $7::int[], $8::text[])
                as f(role, path, media_type, bytes, content)
        where c.id = $1::uuid and c.user_id = $3::uuid
       on conflict (run_id, role, path) do update
         set media_type = excluded.media_type, bytes = excluded.bytes,
             content_base64 = excluded.content_base64, created_at = now()`,
      [
        input.cloudAgentId,
        input.runId,
        userId,
        batch.map((file) => file.role),
        batch.map((file) => file.path),
        batch.map(mediaType),
        batch.map((file) => file.content.length),
        batch.map((file) => file.content.toString("base64")),
      ],
    );
  await queryAs(
    userId,
    `with kept as (
       update osirus.cloud_agents
          set kept_run_id = $2::uuid,
              pull_request_url = coalesce($4, pull_request_url),
              pull_request_branch = coalesce($5, pull_request_branch)
        where id = $1::uuid and user_id = $3::uuid
        returning id
     )
     delete from osirus.cloud_agent_files f
      using kept
      where f.cloud_agent_id = kept.id
        and not $6::boolean
        and (f.run_id <> $2::uuid
             or not (f.role || ':' || f.path) = any($7::text[]))`,
    [
      input.cloudAgentId,
      input.runId,
      userId,
      input.pullRequest?.url ?? null,
      input.pullRequest?.branch ?? null,
      input.keepOlder,
      input.files.map((file) => `${file.role}:${file.path}`),
    ],
  );
  if (input.files.length)
    await queryAs(
      userId,
      `delete from osirus.cloud_agent_files f
        using (
          select id, sum(bytes) over (order by created_at desc, id) as upto
            from osirus.cloud_agent_files
           where user_id = $1::uuid
        ) ranked
        where ranked.id = f.id and ranked.upto > $2::bigint`,
      [userId, input.demo ? DEMO_PERSON_BYTES : PERSON_BYTES],
    );
}

/** The files the agent's last run left, to begin the next one with. */
export async function loadKeptFiles(
  userId: string,
  cloudAgentId: string,
): Promise<SandboxFile[]> {
  const listed = await queryAs<{ id: string; bytes: number }>(
    userId,
    `select id, bytes from osirus.cloud_agent_files
      where cloud_agent_id = $1::uuid and user_id = $2::uuid and role = 'file'
      order by path`,
    [cloudAgentId, userId],
  );
  const files: SandboxFile[] = [];
  for (const batch of batches(listed, (file) => file.bytes)) {
    const rows = await queryAs<{ path: string; content_base64: string }>(
      userId,
      `select path, content_base64 from osirus.cloud_agent_files
        where id = any($1::uuid[]) and user_id = $2::uuid
        order by path`,
      [batch.map((file) => file.id), userId],
    );
    for (const row of rows)
      files.push({
        path: row.path,
        content: Buffer.from(row.content_base64, "base64"),
      });
  }
  return files;
}

/** The changes the agent's last run made in a repository, as one patch. */
export async function loadKeptChanges(
  userId: string,
  cloudAgentId: string,
): Promise<Buffer | null> {
  const [row] = await queryAs<{ content_base64: string }>(
    userId,
    `select content_base64 from osirus.cloud_agent_files
      where cloud_agent_id = $1::uuid and user_id = $2::uuid
        and role = 'changes'
      order by created_at desc
      limit 1`,
    [cloudAgentId, userId],
  );
  return row ? Buffer.from(row.content_base64, "base64") : null;
}
