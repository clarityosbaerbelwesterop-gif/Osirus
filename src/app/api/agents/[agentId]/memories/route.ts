import { z } from "zod";
import {
  forgetEverything,
  isRemembering,
  listMemories,
  memoryOffered,
  setRemembering,
} from "@/lib/agents/memory-store";
import { botNote } from "@/lib/agents/projects";
import { getAgent } from "@/lib/agents/store";
import { isUuid } from "@/lib/gateway/threads";
import { guardAction, guardRead, guardWrite, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ agentId: string }> };

const notFound = () => json({ error: "not_found" }, 404);

/** What the bot knows about this person: their note and the facts it kept. */
export async function GET(_: Request, context: Context) {
  const guard = await guardRead({ route: "memories.read", limit: 60 });
  if (!guard.ok) return guard.response;
  const { identity } = guard;
  const { agentId } = await context.params;
  if (!isUuid(agentId) || !(await getAgent(identity, agentId)))
    return notFound();
  const [note, memories, remembering, offered] = await Promise.all([
    botNote(identity, agentId),
    listMemories(identity, agentId),
    isRemembering(identity, agentId),
    memoryOffered(identity.userId),
  ]);
  return json({ note, memories, remembering, offered });
}

/** Switches remembering on or off; what is there stays. */
export async function PATCH(request: Request, context: Context) {
  const guard = await guardWrite(request, {
    schema: z.object({ remembering: z.boolean() }),
    route: "memories.write",
    limit: 60,
  });
  if (!guard.ok) return guard.response;
  const { agentId } = await context.params;
  if (!isUuid(agentId) || !(await getAgent(guard.identity, agentId)))
    return notFound();
  await setRemembering(guard.identity, agentId, guard.body.remembering);
  return json({ ok: true });
}

/** Forgets everything. */
export async function DELETE(request: Request, context: Context) {
  const guard = await guardAction(request, {
    route: "memories.write",
    limit: 60,
  });
  if (!guard.ok) return guard.response;
  const { agentId } = await context.params;
  if (!isUuid(agentId)) return notFound();
  await forgetEverything(guard.identity, agentId);
  return json({ ok: true });
}
