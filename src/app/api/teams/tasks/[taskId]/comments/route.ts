import { isUuid } from "@/lib/gateway/threads";
import { guardWrite, json } from "@/lib/product/api";
import { NO_TASK, workingTeam } from "@/lib/teams/api";
import { commentSchema } from "@/lib/teams/input";
import { taskCommented } from "@/lib/teams/task-news";
import { commentTask } from "@/lib/teams/tasks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ taskId: string }> };

/** Write into a task's history. */
export async function POST(request: Request, { params }: Context) {
  const guard = await guardWrite(request, {
    schema: commentSchema,
    route: "teams.task.comment",
    limit: 30,
    maxBytes: 20_000,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await workingTeam(userId);
  if (!found.ok) return found.response;
  const { team } = found;
  const { taskId } = await params;
  if (!isUuid(taskId)) return NO_TASK();
  const { body } = guard.body;
  const written = await commentTask(userId, team.id, taskId, body);
  if (!written) return NO_TASK();
  await taskCommented({
    team,
    task: { id: taskId, title: written.title },
    comment: { id: written.id, body },
    by: userId,
    to: written.concerns,
  });
  return json({ comment: { id: written.id } }, 201);
}
