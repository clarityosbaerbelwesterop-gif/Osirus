import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createTestDatabase, type TestDatabase } from "./helpers/pglite";
import { fullTeam, storeSubscription } from "./helpers/team-hub";

// The tasks of a team: who sees them, who works on them, and a history the
// database writes together with each change.

const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));

vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));

const {
  changeTask,
  commentTask,
  countOpenTasks,
  createTask,
  deleteTask,
  listTasks,
  loadTask,
} = await import("../src/lib/teams/tasks");
const { actorOf, eventText } = await import("../src/lib/teams/task-types");
const { deleteAccount } = await import("../src/lib/privacy/account");

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
}, 120000);

afterAll(async () => {
  await db.close();
});

beforeEach(() => {
  holder.db = db;
});

type Team = Awaited<ReturnType<typeof fullTeam>>;

const input = (values: Partial<Parameters<typeof createTask>[2]> = {}) => ({
  title: "Angebot für die Schule schreiben",
  detail: "",
  priority: "normal" as const,
  dueOn: null,
  assigneeId: null,
  ...values,
});

async function newTask(
  team: Team,
  by: { userId: string },
  values: Partial<Parameters<typeof createTask>[2]> = {},
) {
  const created = await createTask(by.userId, team.teamId, input(values));
  if ("refused" in created) throw new Error(created.refused);
  return created.id;
}

/** The history as a person reads it: who, and what. */
const told = async (person: { userId: string }, team: Team, taskId: string) =>
  (await loadTask(person.userId, team.teamId, taskId))!.history.map(
    (event) => `${actorOf(event)} ${eventText(event)}`,
  );

describe("who sees a task", () => {
  it("shows people of another team, and of none, nothing of it", async () => {
    const team = await fullTeam(db, "Seen");
    const other = await fullTeam(db, "Elsewhere");
    const taskId = await newTask(team, team.lead, {
      assigneeId: team.member.userId,
    });
    await commentTask(team.lead.userId, team.teamId, taskId, "Bis Freitag.");

    for (const person of [other.member, other.lead, team.stranger]) {
      expect(await loadTask(person.userId, team.teamId, taskId)).toBeNull();
      expect(await loadTask(person.userId, other.teamId, taskId)).toBeNull();
      expect(
        await listTasks(person.userId, team.teamId, { done: false }),
      ).toEqual([]);
      for (const sql of [
        "select id from osirus.team_tasks where id = $1",
        "select id from osirus.team_task_events where task_id = $1",
        "select id from osirus.team_task_history($1)",
      ])
        expect(await db.queryAs(person.userId, sql, [taskId]), sql).toEqual([]);
    }
    expect(
      (await loadTask(team.member.userId, team.teamId, taskId))!.history,
    ).toHaveLength(2);
  });

  it("lists a person's own tasks and everyone's, the urgent and the due ones first", async () => {
    const team = await fullTeam(db, "List");
    const mine = { assigneeId: team.member.userId };
    await newTask(team, team.lead, {
      ...mine,
      title: "Später",
      priority: "low",
    });
    await newTask(team, team.lead, {
      ...mine,
      title: "Im Mai",
      dueOn: "2027-05-01",
    });
    await newTask(team, team.lead, {
      ...mine,
      title: "Im März",
      dueOn: "2027-03-01",
    });
    await newTask(team, team.lead, {
      ...mine,
      title: "Sofort",
      priority: "urgent",
    });
    await newTask(team, team.lead, { title: "Ohne jemanden" });
    const finished = await newTask(team, team.lead, {
      ...mine,
      title: "Fertig",
    });
    await changeTask(team.member.userId, team.teamId, finished, {
      state: "done",
    });

    const titles = async (filter: Parameters<typeof listTasks>[2]) =>
      (await listTasks(team.member.userId, team.teamId, filter)).map(
        (task) => task.title,
      );

    expect(
      await titles({ assigneeId: team.member.userId, done: false }),
    ).toEqual(["Sofort", "Im März", "Im Mai", "Später"]);
    expect(await titles({ done: false })).toContain("Ohne jemanden");
    expect(await titles({ done: true })).toEqual(["Fertig"]);
    expect(await countOpenTasks(team.member.userId, team.teamId)).toEqual({
      mine: 4,
      all: 5,
    });
  });
});

describe("who works on a task", () => {
  it("is every member of the team, and nobody from outside", async () => {
    const team = await fullTeam(db, "Work");
    const other = await fullTeam(db, "Outside");
    const taskId = await newTask(team, team.member);

    expect(
      await changeTask(team.admin.userId, team.teamId, taskId, {
        state: "in_progress",
      }),
    ).toMatchObject({ before: null });
    for (const person of [other.lead, team.stranger]) {
      expect(
        await changeTask(person.userId, team.teamId, taskId, { title: "Weg" }),
      ).toBeNull();
      expect(
        await commentTask(person.userId, team.teamId, taskId, "Hallo"),
      ).toBeNull();
      expect(await deleteTask(person.userId, team.teamId, taskId)).toBe(false);
      expect(await createTask(person.userId, team.teamId, input())).toEqual({
        refused: "no_seat",
      });
    }
    expect(
      (await loadTask(team.lead.userId, team.teamId, taskId))!.task,
    ).toMatchObject({
      title: "Angebot für die Schule schreiben",
      state: "in_progress",
    });
  });

  it("belongs to a member of this team or to nobody", async () => {
    const team = await fullTeam(db, "Assign");
    const other = await fullTeam(db, "Foreign");

    for (const outsider of [team.stranger, other.member]) {
      expect(
        await createTask(
          team.lead.userId,
          team.teamId,
          input({ assigneeId: outsider.userId }),
        ),
      ).toEqual({ refused: "no_member" });
      const taskId = await newTask(team, team.lead);
      expect(
        await changeTask(team.lead.userId, team.teamId, taskId, {
          assigneeId: outsider.userId,
        }),
      ).toEqual({ refused: "no_member" });
    }
  });

  it("can be read without a paid seat, but not changed", async () => {
    const team = await fullTeam(db, "Seatless");
    const taskId = await newTask(team, team.member);
    await storeSubscription(db, team.lead.userId, { seats: 2 });
    // Two seats are left for three people: whoever joined last has none.
    await db.raw(
      "update osirus.billing_subscriptions set quantity = 2 where user_id = $1",
      [team.lead.userId],
    );

    expect(
      (await loadTask(team.member.userId, team.teamId, taskId))!.task.id,
    ).toBe(taskId);
    expect(
      await changeTask(team.member.userId, team.teamId, taskId, {
        title: "Neu",
      }),
    ).toBeNull();
    expect(await createTask(team.member.userId, team.teamId, input())).toEqual({
      refused: "no_seat",
    });
    await expect(
      commentTask(team.member.userId, team.teamId, taskId, "Noch da"),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("is deleted by whoever created it or by an admin, with its history", async () => {
    const team = await fullTeam(db, "Delete");
    const byLead = await newTask(team, team.lead, {
      assigneeId: team.member.userId,
    });
    const byMember = await newTask(team, team.member);

    expect(await deleteTask(team.member.userId, team.teamId, byLead)).toBe(
      false,
    );
    expect(await deleteTask(team.member.userId, team.teamId, byMember)).toBe(
      true,
    );
    expect(await deleteTask(team.admin.userId, team.teamId, byLead)).toBe(true);
    expect(
      await db.raw(
        "select id from osirus.team_task_events where task_id = any($1::uuid[])",
        [[byLead, byMember]],
      ),
    ).toEqual([]);
  });
});

describe("the history of a task", () => {
  it("tells who did what, in order and in words", async () => {
    const team = await fullTeam(db, "Story");
    const { lead, admin, member, teamId } = team;
    const taskId = await newTask(team, lead, { assigneeId: member.userId });
    await changeTask(member.userId, teamId, taskId, { state: "in_progress" });
    await changeTask(admin.userId, teamId, taskId, {
      priority: "urgent",
      dueOn: "2027-01-15",
    });
    await commentTask(lead.userId, teamId, taskId, "Die Maße stehen im Plan.");
    await changeTask(member.userId, teamId, taskId, {
      assigneeId: admin.userId,
    });
    await changeTask(lead.userId, teamId, taskId, { assigneeId: null });
    await changeTask(admin.userId, teamId, taskId, {
      assigneeId: admin.userId,
    });
    await changeTask(admin.userId, teamId, taskId, { state: "done" });

    expect(await told(member, team, taskId)).toEqual([
      "LeaStory hat die Aufgabe angelegt und MiaStory gegeben",
      "MiaStory hat den Status auf „In Arbeit“ gesetzt",
      "AdamStory hat Priorität und Fälligkeit geändert",
      "LeaStory hat kommentiert",
      "MiaStory hat die Aufgabe AdamStory gegeben",
      "LeaStory hat die Zuständigkeit entfernt (vorher AdamStory)",
      "AdamStory hat die Aufgabe übernommen",
      "AdamStory hat den Status auf „Erledigt“ gesetzt",
    ]);
  });

  it("does not grow when nothing changes", async () => {
    const team = await fullTeam(db, "Same");
    const taskId = await newTask(team, team.lead);

    await changeTask(team.lead.userId, team.teamId, taskId, {
      title: "Angebot für die Schule schreiben",
      state: "open",
      priority: "normal",
      assigneeId: null,
    });

    expect(await told(team.lead, team, taskId)).toHaveLength(1);
  });

  it("can only be added to, by comments in one's own name", async () => {
    const team = await fullTeam(db, "Append");
    const { lead, member, teamId } = team;
    const taskId = await newTask(team, lead);
    await commentTask(lead.userId, teamId, taskId, "So machen wir es.");
    const add = (columns: string, values: string, params: unknown[]) =>
      db.queryAs(
        member.userId,
        `insert into osirus.team_task_events (team_id, task_id, ${columns})
         values ($1, $2, ${values})`,
        [teamId, taskId, ...params],
      );

    for (const sql of [
      "update osirus.team_task_events set body = 'Nie gesagt' where task_id = $1",
      "delete from osirus.team_task_events where task_id = $1",
    ])
      await expect(
        db.queryAs(lead.userId, sql, [taskId]),
        sql,
      ).rejects.toMatchObject({ code: "42501" });
    // In someone else's name, as another kind of entry, or as the AI.
    await expect(
      add("kind, actor_id, body", "'comment', $3, 'Ich war es'", [lead.userId]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      add("kind, actor_id", "'created', $3", [member.userId]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      add("kind, actor_id, body", "'report', $3, 'Alles fertig'", [
        member.userId,
      ]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      add("kind, actor_kind, actor_id, body", "'report', 'ai', $3, 'Fertig'", [
        member.userId,
      ]),
    ).rejects.toMatchObject({ code: "42501" });
    expect(await told(lead, team, taskId)).toHaveLength(2);
  });

  it("tells who should hear of a comment: whoever has or created the task", async () => {
    const team = await fullTeam(db, "Hear");
    const { lead, admin, member, teamId } = team;
    const taskId = await newTask(team, lead, { assigneeId: member.userId });

    const concerns = async (person: { userId: string }) =>
      (await commentTask(person.userId, teamId, taskId, "Frage"))!.concerns;

    expect((await concerns(admin)).sort()).toEqual(
      [lead.userId, member.userId].sort(),
    );
    expect(await concerns(member)).toEqual([lead.userId]);
    expect(await concerns(lead)).toEqual([member.userId]);
  });
});

describe("a task outlives the people on it", () => {
  it("belongs to nobody again when its member leaves the team", async () => {
    const team = await fullTeam(db, "Leave");
    const { lead, member, teamId } = team;
    const taskId = await newTask(team, lead, { assigneeId: member.userId });
    const theirs = await newTask(team, member);

    await db.queryAs(
      member.userId,
      "delete from osirus.team_members where user_id = $1",
      [member.userId],
    );

    const after = await loadTask(lead.userId, teamId, taskId);
    expect(after!.task.assigneeId).toBeNull();
    expect(await told(lead, team, taskId)).toEqual([
      "LeaLeave hat die Aufgabe angelegt und MiaLeave gegeben",
      "MiaLeave hat die Zuständigkeit entfernt (vorher MiaLeave)",
    ]);
    // They no longer hear of the task they created, nor see it.
    expect(
      (await commentTask(lead.userId, teamId, theirs, "Und nun?"))!.concerns,
    ).toEqual([]);
    expect(await loadTask(member.userId, teamId, theirs)).toBeNull();
  });

  it("keeps its history without a name when an account is deleted", async () => {
    const team = await fullTeam(db, "Gone");
    const { lead, member, teamId } = team;
    const taskId = await newTask(team, member, { assigneeId: member.userId });
    await commentTask(member.userId, teamId, taskId, "Ich kümmere mich.");

    await deleteAccount(member as never, { endSubscription: true });

    const after = (await loadTask(lead.userId, teamId, taskId))!;
    expect(after.task).toMatchObject({ assigneeId: null, createdBy: null });
    expect(after.history.map((event) => event.actor.name)).toEqual([
      null,
      null,
      null,
    ]);
    expect(await told(lead, team, taskId)).toEqual([
      "Ehemaliges Mitglied hat die Aufgabe angelegt",
      "Ehemaliges Mitglied hat kommentiert",
      "Ehemaliges Mitglied hat die Zuständigkeit entfernt",
    ]);
  });

  it("goes with the team when the team is dissolved", async () => {
    const team = await fullTeam(db, "Dissolve");
    const taskId = await newTask(team, team.member, {
      assigneeId: team.admin.userId,
    });
    await storeSubscription(db, team.lead.userId, { seats: 5 });
    await db.raw(
      "update osirus.billing_subscriptions set status = 'canceled' where user_id = $1",
      [team.lead.userId],
    );

    await db.queryAs(
      team.lead.userId,
      "delete from osirus.teams where id = $1",
      [team.teamId],
    );

    for (const sql of [
      "select 1 from osirus.team_tasks where id = $1",
      "select 1 from osirus.team_task_events where task_id = $1",
    ])
      expect(await db.raw(sql, [taskId]), sql).toEqual([]);
  });
});
