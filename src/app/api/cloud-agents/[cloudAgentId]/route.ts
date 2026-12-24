import { changeSchema, inWords, notFound } from "@/lib/cloud-agents/api";
import { cloudAgentDetail } from "@/lib/cloud-agents/detail";
import {
  archiveCloudAgent,
  loadCloudAgent,
  renameCloudAgent,
} from "@/lib/cloud-agents/store";
import { isOver } from "@/lib/cloud-agents/types";
import { isUuid } from "@/lib/gateway/threads";
import { guardRead, guardWrite, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type Context = { params: Promise<{ cloudAgentId: string }> };

/** One agent with its conversation and what it left behind. */
export async function GET(_request: Request, context: Context) {
  const guard = await guardRead({ route: "cloud-agents.read", limit: 120 });
  if (!guard.ok) return inWords(guard.response);
  const { cloudAgentId } = await context.params;
  const agent = isUuid(cloudAgentId)
    ? await cloudAgentDetail(guard.identity, cloudAgentId)
    : null;
  return agent ? json({ agent }) : notFound();
}

/** Renames it, or moves it into the archive and back. */
export async function PATCH(request: Request, context: Context) {
  const guard = await guardWrite(request, {
    schema: changeSchema,
    route: "cloud-agents.write",
    limit: 30,
  });
  if (!guard.ok) return inWords(guard.response);
  const { cloudAgentId } = await context.params;
  const agent = isUuid(cloudAgentId)
    ? await loadCloudAgent(guard.identity, cloudAgentId)
    : null;
  if (!agent) return notFound();
  const { title, archived } = guard.body;
  if (archived && !isOver(agent.status))
    return json(
      {
        error: "still_working",
        message:
          "Er arbeitet noch. Stoppe ihn zuerst, dann kannst du ihn archivieren.",
      },
      409,
    );
  if (title !== undefined)
    await renameCloudAgent(guard.identity, cloudAgentId, title);
  if (archived !== undefined)
    await archiveCloudAgent(guard.identity, cloudAgentId, archived);
  return json({ ok: true });
}
