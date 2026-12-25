import "server-only";
import { startCovers } from "./cover-wake";
import { notifyMember } from "./notify";
import { listMembers } from "./store";
import type { TeamView } from "./types";

// Who else learns of a change to a task. None of this decides whether the
// change stands: it is stored before, and stays when a notice gets lost.

/** What the person is called among colleagues. */
async function nameIn(team: TeamView, userId: string) {
  const members = await listMembers(userId, team.id).catch(() => []);
  return members.find((one) => one.userId === userId)?.name ?? "Jemand";
}

/** Somebody got a task: a notice for them, and the AI's turn if they are away. */
export async function taskGiven(input: {
  team: TeamView;
  task: { id: string; title: string };
  /** Whoever gave it. */
  by: string;
  to: string;
}) {
  const { team, task, by, to } = input;
  if (to !== by)
    await notifyMember(to, {
      kind: "team_task",
      title: `${await nameIn(team, by)} hat dir eine Aufgabe gegeben`,
      body: task.title,
      dedupeKey: `team-task:given:${task.id}:${Date.now()}`,
      teamTaskId: task.id,
    }).catch(() => false);
  await startCovers(to);
}

/** Somebody wrote a comment: a notice for whoever has or created the task. */
export async function taskCommented(input: {
  team: TeamView;
  task: { id: string; title: string };
  comment: { id: string; body: string };
  by: string;
  to: string[];
}) {
  const { team, task, comment, by, to } = input;
  if (!to.length) return;
  const name = await nameIn(team, by);
  await Promise.all(
    to.map((person) =>
      notifyMember(person, {
        kind: "team_task",
        title: `${name} hat „${task.title}“ kommentiert`,
        body: comment.body.slice(0, 300),
        dedupeKey: `team-task:comment:${comment.id}`,
        teamTaskId: task.id,
      }).catch(() => false),
    ),
  );
}
