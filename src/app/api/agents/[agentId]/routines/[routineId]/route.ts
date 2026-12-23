import { changeRoutineSchema } from "@/lib/agents/routine-input";
import {
  deleteRoutine,
  planRoutineNow,
  updateRoutine,
} from "@/lib/agents/routine-store";
import { wakeRoutine } from "@/lib/agents/routine-wake";
import { REFUSAL_TEXT } from "@/lib/agents/routines";
import { isUuid } from "@/lib/gateway/threads";
import { guardAction, guardWrite, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ agentId: string; routineId: string }> };

const notFound = () =>
  json(
    { error: "not_found", message: "Diese Routine gibt es nicht mehr." },
    404,
  );

/** Changes a routine or switches it on and off. */
export async function PATCH(request: Request, context: Context) {
  const guard = await guardWrite(request, {
    schema: changeRoutineSchema,
    route: "routines.write",
    limit: 20,
  });
  if (!guard.ok) return guard.response;
  const { agentId, routineId } = await context.params;
  if (!isUuid(agentId) || !isUuid(routineId)) return notFound();
  const result = await updateRoutine(
    guard.identity,
    agentId,
    routineId,
    guard.body,
  );
  if (!result) return notFound();
  if ("refused" in result)
    return json(
      { error: result.refused, message: REFUSAL_TEXT[result.refused] },
      403,
    );
  const { routine } = result;
  if (routine.nextRunAt)
    await wakeRoutine(routine.id, new Date(routine.nextRunAt));
  return json({ routine });
}

/** Runs it once now, outside its times. */
export async function POST(request: Request, context: Context) {
  const guard = await guardAction(request, {
    route: "routines.run",
    limit: 5,
  });
  if (!guard.ok) return guard.response;
  const { agentId, routineId } = await context.params;
  if (!isUuid(agentId) || !isUuid(routineId)) return notFound();
  const planned = await planRoutineNow(guard.identity, agentId, routineId);
  if (!planned) return notFound();
  if (planned === "running")
    return json(
      { error: "running", message: "Diese Routine läuft gerade." },
      409,
    );
  if (await wakeRoutine(routineId, new Date(planned.nextRunAt!)))
    return json({ routine: planned }, 202);
  // Nobody will start it: its next regular time counts again.
  await updateRoutine(guard.identity, agentId, routineId, {
    schedule: planned.schedule,
  });
  return json(
    {
      error: "service_unavailable",
      message: "Das hat gerade nicht geklappt. Versuch es gleich noch mal.",
    },
    503,
  );
}

export async function DELETE(request: Request, context: Context) {
  const guard = await guardAction(request, {
    route: "routines.write",
    limit: 20,
  });
  if (!guard.ok) return guard.response;
  const { agentId, routineId } = await context.params;
  if (!isUuid(agentId) || !isUuid(routineId)) return notFound();
  return (await deleteRoutine(guard.identity, agentId, routineId))
    ? json({ ok: true })
    : notFound();
}
