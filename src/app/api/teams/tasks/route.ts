import { guardWrite, json } from "@/lib/product/api";
import { TASK_REFUSED, workingTeam } from "@/lib/teams/api";
import { messagesById } from "@/lib/teams/channel-store";
import { createTaskSchema } from "@/lib/teams/input";
import { taskGiven } from "@/lib/teams/task-news";
import { createTask } from "@/lib/teams/tasks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Put a task into the caller's team, for a member or for nobody yet. */
export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema: createTaskSchema,
    route: "teams.task.create",
    limit: 30,
    maxBytes: 40_000,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await workingTeam(userId);
  if (!found.ok) return found.response;
  const { team } = found;
  const created = await createTask(userId, team.id, guard.body);
  if ("refused" in created) return TASK_REFUSED[created.refused]();
  const { title, assigneeId, messageId } = guard.body;
  if (assigneeId)
    await taskGiven({
      team,
      task: { id: created.id, title },
      by: userId,
      to: assigneeId,
    });
  return json(
    {
      task: { id: created.id },
      // The message shows its task from now on.
      ...(messageId
        ? { messages: await messagesById(userId, [messageId]) }
        : {}),
    },
    201,
  );
}
