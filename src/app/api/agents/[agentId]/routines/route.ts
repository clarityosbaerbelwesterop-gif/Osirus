import { createRoutineSchema } from "@/lib/agents/routine-input";
import {
  createRoutine,
  listRoutines,
  routineAllowance,
} from "@/lib/agents/routine-store";
import { wakeRoutine } from "@/lib/agents/routine-wake";
import { REFUSAL_TEXT } from "@/lib/agents/routines";
import { getAgent } from "@/lib/agents/store";
import { isUuid } from "@/lib/gateway/threads";
import { guardRead, guardWrite, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ agentId: string }> };

export async function GET(_: Request, context: Context) {
  const guard = await guardRead({ route: "routines.read", limit: 60 });
  if (!guard.ok) return guard.response;
  const { agentId } = await context.params;
  if (!isUuid(agentId) || !(await getAgent(guard.identity, agentId)))
    return json({ error: "not_found" }, 404);
  const [routines, allowance] = await Promise.all([
    listRoutines(guard.identity, agentId),
    routineAllowance(guard.identity),
  ]);
  return json({ routines, allowance });
}

export async function POST(request: Request, context: Context) {
  const guard = await guardWrite(request, {
    schema: createRoutineSchema,
    route: "routines.write",
    limit: 20,
  });
  if (!guard.ok) return guard.response;
  const { agentId } = await context.params;
  if (!isUuid(agentId) || !(await getAgent(guard.identity, agentId)))
    return json({ error: "not_found" }, 404);
  const result = await createRoutine(guard.identity, agentId, guard.body);
  if ("refused" in result)
    return json(
      { error: result.refused, message: REFUSAL_TEXT[result.refused] },
      403,
    );
  const { routine } = result;
  if (routine.nextRunAt)
    await wakeRoutine(routine.id, new Date(routine.nextRunAt));
  return json({ routine }, 201);
}
