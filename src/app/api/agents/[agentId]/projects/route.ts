import { COMPUTER_FILES_WORKSPACE_MAX_BYTES } from "@/lib/agents/bot-computer-files";
import { loadProductSession } from "@/lib/product/session";
import { after } from "next/server";
import { z } from "zod";
import { guardWrite, guardRead, json } from "@/lib/product/api";
import { queryAs } from "@/lib/db/client";
import { getAgent, listAgents } from "@/lib/agents/store";
import {
  botNote,
  saveNote,
  projects,
  enqueue,
  workOnDocument,
} from "@/lib/agents/projects";
import { computerName } from "@/lib/agents/bot-computer-plan";
import { resolveSandbox } from "@/lib/sandbox";
export const maxDuration = 300;
type Context = { params: Promise<{ agentId: string }> };
const uuid = z.string().uuid();
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("note"), note: z.string().trim().max(4000) }),
  z.object({
    action: z.literal("task"),
    goal: z.string().trim().min(1).max(4000),
    folder: z.string().trim().min(1).max(64),
    id: uuid,
    sourceId: uuid.optional(),
  }),
  z.object({ action: z.literal("remove"), id: uuid }),
  z.object({ action: z.literal("checkpoint") }),
  z.object({ action: z.literal("restore"), confirm: z.literal(true) }),
]);
export async function GET(_: Request, ctx: Context) {
  const guard = await guardRead({ route: "projects.read", limit: 60 });
  if (!guard.ok) return guard.response;
  const p = guard.identity,
    id = (await ctx.params).agentId;
  if (!uuid.safeParse(id).success || !(await getAgent(p, id)))
    return json({}, 404);
  const [note, documents, bots, checkpoints] = await Promise.all([
    botNote(p, id),
    projects(p),
    listAgents(p),
    queryAs<{ at: string }>(
      p.userId,
      "select checkpoint_at as at from osirus.bot_computer_files where workspace_id=$1 and agent_id=$2 and checkpoint_at>now()-interval '7 days'",
      [p.workspaceId, id],
    ),
  ]);
  return json({
    note,
    documents,
    bots: bots
      .filter((b) => b.status === "active")
      .map(({ id, name }) => ({ id, name })),
    checkpoint: checkpoints[0]?.at ?? null,
  });
}
export async function POST(request: Request, ctx: Context) {
  const guard = await guardWrite(request, {
    schema,
    route: "projects.write",
    limit: 15,
    maxBytes: 20000,
  });
  if (!guard.ok) return guard.response;
  const p = guard.identity,
    id = (await ctx.params).agentId,
    b = guard.body;
  const agent = uuid.safeParse(id).success ? await getAgent(p, id) : null;
  if (!agent || agent.status !== "active") return json({}, 404);
  if (b.action === "note") await saveNote(p, id, b.note);
  else if (b.action === "task") {
    const session = await loadProductSession();
    if (!session || session.identity.userId !== p.userId) return json({}, 401);
    if (!(await enqueue(p, id, b)))
      return json(
        {
          message:
            "Ein Auftrag läuft bereits oder die Vorlage fehlt. Aktualisiere die Liste.",
        },
        409,
      );
    after(() => workOnDocument(p, b.id, session.user));
    return json({ ok: true }, 202);
  } else if (b.action === "remove") {
    await queryAs(
      p.userId,
      "delete from osirus.bot_documents where workspace_id=$1 and user_id=$2 and id=$3 and state not in ('working','review')",
      [p.workspaceId, p.userId, b.id],
    );
  } else {
    const params = [p.workspaceId, id];
    const conflict = () =>
      json(
        {
          message:
            "Kein gespeicherter Stand verfügbar. Aktualisiere die Liste.",
        },
        409,
      );
    const driver = await resolveSandbox();
    const name = computerName(p.workspaceId, id);
    const live = await driver.reattach?.(name);
    if (live) {
      const { saveFolder } = await import("@/lib/agents/bot-computer");
      const { databaseComputerFiles } =
        await import("@/lib/agents/bot-computer-files");
      if (!(await saveFolder(live, databaseComputerFiles(p, id))))
        return json(
          {
            message:
              "Aktueller Ordner konnte nicht gesichert werden. Die Dateien bleiben unverändert.",
          },
          409,
        );
    }
    if (b.action === "restore") {
      const [saved] = await queryAs<{ version: string }>(
        p.userId,
        "select updated_at::text as version from osirus.bot_computer_files where workspace_id=$1 and agent_id=$2 and checkpoint_at>now()-interval '7 days' and checkpoint is not null",
        params,
      );
      if (!saved) return conflict();
      if (!(await driver.remove?.(name)))
        return json(
          { message: "Beende zuerst den Computer und versuche es erneut." },
          409,
        );
      const swapped = await queryAs(
        p.userId,
        "update osirus.bot_computer_files set archive=checkpoint,size_bytes=octet_length(checkpoint),checkpoint=archive,checkpoint_at=now(),updated_at=now() where workspace_id=$1 and agent_id=$2 and updated_at::text=$3 and checkpoint is not null returning agent_id",
        [...params, saved.version],
      );
      if (!swapped.length) return conflict();
    } else {
      const saved = await queryAs(
        p.userId,
        `update osirus.bot_computer_files set checkpoint=archive,checkpoint_at=now(),updated_at=now()
where workspace_id=$1 and agent_id=$2 and updated_at>now()-interval '7 days'
and size_bytes+(select sum(size_bytes+case when agent_id<>$2 and checkpoint_at>now()-interval '7 days' then coalesce(octet_length(checkpoint),0) else 0 end)
 from osirus.bot_computer_files where workspace_id=$1)<=$3 returning agent_id`,
        [...params, COMPUTER_FILES_WORKSPACE_MAX_BYTES],
      );
      if (!saved.length)
        return json(
          {
            message:
              "Kein gesicherter Ordner verfügbar oder zu wenig Speicherplatz für die Kopie.",
          },
          409,
        );
    }
  }
  return json({ ok: true });
}
