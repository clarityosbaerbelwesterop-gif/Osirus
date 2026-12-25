import { isUuid } from "@/lib/gateway/threads";
import { guardAction, guardWrite, json } from "@/lib/product/api";
import {
  callersTeam,
  NO_TASK,
  refuse,
  TASK_REFUSED,
  workingTeam,
} from "@/lib/teams/api";
import { changeTaskSchema } from "@/lib/teams/input";
import { taskGiven } from "@/lib/teams/task-news";
import { changeTask, deleteTask, loadTask } from "@/lib/teams/tasks";
import { startCovers } from "@/lib/teams/cover-wake";
import { canManage } from "@/lib/teams/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ taskId: string }> };

/** Change a task: its text, state, priority, date, or whom it belongs to. */
export async function PATCH(request: Request, { params }: Context) {
  const guard = await guardWrite(request, {
    schema: changeTaskSchema,
    route: "teams.task.change",
    limit: 60,
    maxBytes: 40_000,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await workingTeam(userId);
  if (!found.ok) return found.response;
  const { team } = found;
  const { taskId } = await params;
  if (!isUuid(taskId)) return NO_TASK();
  const changed = await changeTask(userId, team.id, taskId, guard.body);
  if (!changed) return NO_TASK();
  if ("refused" in changed) return TASK_REFUSED[changed.refused]();
  const { assigneeId, before, title } = changed;
  if (assigneeId && assigneeId !== before)
    await taskGiven({
      team,
      task: { id: taskId, title },
      by: userId,
      to: assigneeId,
    });
  // Opened again while its member is away: open work is taken up.
  else if (assigneeId && guard.body.state && guard.body.state !== "done")
    await startCovers(assigneeId);
  return json({ changed: true });
}

/** Delete a task with its history: admins, and whoever created it. */
export async function DELETE(request: Request, { params }: Context) {
  const guard = await guardAction(request, {
    route: "teams.task.delete",
    limit: 30,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await callersTeam(userId);
  if (!found.ok) return found.response;
  const { team } = found;
  const { taskId } = await params;
  const known = isUuid(taskId) ? await loadTask(userId, team.id, taskId) : null;
  if (!known) return NO_TASK();
  if (!canManage(team.me.role) && known.task.createdBy !== userId)
    return refuse(
      403,
      "not_yours",
      "Löschen kann eine Aufgabe, wer sie angelegt hat, oder die Leitung und Verwaltung des Teams.",
    );
  if (!(await deleteTask(userId, team.id, taskId))) return NO_TASK();
  return json({ deleted: true });
}
