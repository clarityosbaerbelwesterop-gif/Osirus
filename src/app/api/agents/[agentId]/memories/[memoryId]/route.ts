import { z } from "zod";
import { MEMORY_LIMITS, oneLine, refusedFact } from "@/lib/agents/memories";
import { changeFact, forgetFact } from "@/lib/agents/memory-store";
import { isUuid } from "@/lib/gateway/threads";
import { guardAction, guardWrite, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ agentId: string; memoryId: string }> };

const notFound = () =>
  json(
    { error: "not_found", message: "Diese Erinnerung gibt es nicht mehr." },
    404,
  );

export async function PATCH(request: Request, context: Context) {
  const guard = await guardWrite(request, {
    schema: z.object({
      fact: z
        .string()
        .transform(oneLine)
        .pipe(z.string().min(1).max(MEMORY_LIMITS.chars)),
    }),
    route: "memories.write",
    limit: 60,
  });
  if (!guard.ok) return guard.response;
  const { agentId, memoryId } = await context.params;
  if (!isUuid(agentId) || !isUuid(memoryId)) return notFound();
  if (refusedFact(guard.body.fact))
    return json(
      {
        error: "refused",
        message:
          "Das wird hier nicht gespeichert. Zugangs- und Zahlungsdaten sowie Angaben zu Gesundheit, Religion, Politik, Herkunft oder Sexualität bleiben draußen.",
      },
      422,
    );
  const memory = await changeFact(
    guard.identity,
    agentId,
    memoryId,
    guard.body.fact,
  );
  if (memory === "known")
    return json(
      { error: "known", message: "Das steht schon in der Liste." },
      409,
    );
  return memory ? json({ memory }) : notFound();
}

export async function DELETE(request: Request, context: Context) {
  const guard = await guardAction(request, {
    route: "memories.write",
    limit: 60,
  });
  if (!guard.ok) return guard.response;
  const { agentId, memoryId } = await context.params;
  if (!isUuid(agentId) || !isUuid(memoryId)) return notFound();
  return (await forgetFact(guard.identity, agentId, memoryId))
    ? json({ ok: true })
    : notFound();
}
