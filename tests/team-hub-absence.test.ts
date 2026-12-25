import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";
import { fullTeam } from "./helpers/team-hub";

// Being away, and which of the member's tasks the AI takes up: the rules in
// the database (migration 050) that decide it, without any model.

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

const { comeBack, coveredTasks, goAway, listAbsences, markCoverSeen } =
  await import("../src/lib/teams/absence");
const { claimCover, dueCovers, finishCover } =
  await import("../src/lib/teams/cover-store");
const { changeTask, createTask, loadTask } =
  await import("../src/lib/teams/tasks");
const { actorOf, eventText } = await import("../src/lib/teams/task-types");
const { today } = await import("../src/lib/teams/words");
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

const inDays = (days: number) =>
  today(new Date(Date.now() + days * 86_400_000));

const away = (
  person: TestIdentity,
  cover: "none" | "report" | "handover",
  colleague?: TestIdentity,
  until = inDays(5),
) =>
  goAway(person.userId, {
    until,
    cover,
    colleagueId: colleague?.userId ?? null,
  });

async function taskFor(
  team: Team,
  assignee: TestIdentity | null,
  values: Partial<Parameters<typeof createTask>[2]> = {},
) {
  const created = await createTask(team.lead.userId, team.teamId, {
    title: "Angebot schreiben",
    detail: "",
    priority: "normal",
    dueOn: null,
    assigneeId: assignee?.userId ?? null,
    ...values,
  });
  if ("refused" in created) throw new Error(created.refused);
  return created.id;
}

/** The one absence of this member with something due; fails when there is none. */
async function due(person: TestIdentity) {
  const [absence, ...more] = await dueCovers(person.userId);
  expect(more).toEqual([]);
  expect(absence).toBeDefined();
  return absence!;
}

async function claimed(absenceId: string) {
  const claim = await claimCover(absenceId);
  if (claim.kind !== "claimed") throw new Error(claim.kind);
  return { absenceId, ...claim };
}

const report = (text = "### Vorbereitet\nEin Entwurf.") =>
  ({ kind: "report", report: text }) as const;
const notice = { title: "Du übernimmst eine Aufgabe", body: "Angebot" };
const inAnHour = () => new Date(Date.now() + 3_600_000);

const told = async (team: Team, taskId: string) =>
  (await loadTask(team.lead.userId, team.teamId, taskId))!.history.map(
    (event) => `${actorOf(event)} ${eventText(event)}`,
  );

const assigneeOf = async (team: Team, taskId: string) =>
  (await loadTask(team.lead.userId, team.teamId, taskId))!.task.assigneeId;

const passTime = (absenceId: string, column: "due_at" | "lease_until") =>
  db.raw(
    `update osirus.team_covers set ${column} = now() - interval '1 second'
      where absence_id = $1 and ${column} is not null`,
    [absenceId],
  );

const notices = (person: TestIdentity) =>
  db.queryAs<{ kind: string; title: string; team_task_id: string }>(
    person.userId,
    `select kind, title, team_task_id from osirus.notifications
      where user_id = $1`,
    [person.userId],
  );

describe("saying that one is away", () => {
  it("tells what is wrong with a choice instead of taking it", async () => {
    const team = await fullTeam(db, "Wrong");
    const { lead, admin, member, stranger } = team;

    expect(await away(member, "none", undefined, inDays(-1))).toBe("past");
    expect(await away(member, "none", undefined, inDays(400))).toBe("too_far");
    expect(await away(member, "handover")).toBe("no_colleague");
    expect(await away(member, "handover", member)).toBe("no_colleague");
    expect(await away(member, "handover", stranger)).toBe("no_colleague");
    expect(await away(stranger, "none")).toBe("no_team");
    expect(await away(admin, "none")).toBe("away");
    expect(await away(member, "handover", admin)).toBe("colleague_away");

    expect(
      (await listAbsences(lead.userId, team.teamId)).map((one) => one.userId),
    ).toEqual([admin.userId]);
  });

  it("needs a paid seat", async () => {
    const team = await fullTeam(db, "Unpaid");
    await db.raw(
      "update osirus.billing_subscriptions set quantity = 2 where user_id = $1",
      [team.lead.userId],
    );

    expect(await away(team.member, "report")).toBe("no_seat");
    expect(await away(team.admin, "handover", team.member)).toBe(
      "no_colleague",
    );
  });

  it("lasts through the last day and ends by itself after it", async () => {
    const team = await fullTeam(db, "Days");
    await away(team.member, "report", undefined, inDays(0));
    const seen = () => listAbsences(team.lead.userId, team.teamId);

    expect(await seen()).toEqual([
      {
        userId: team.member.userId,
        until: inDays(0),
        cover: "report",
        coverId: null,
      },
    ]);

    await db.raw(
      "update osirus.team_absences set until = until - 1 where user_id = $1",
      [team.member.userId],
    );
    await taskFor(team, team.member);

    expect(await seen()).toEqual([]);
    expect(await dueCovers(team.member.userId)).toEqual([]);
  });

  it("goes on when only the day changes, and starts anew with another choice", async () => {
    const team = await fullTeam(db, "Change");
    const taskId = await taskFor(team, team.member);
    await away(team.member, "report");
    const first = await due(team.member);
    await finishCover(await claimed(first), report());

    expect(await away(team.member, "report", undefined, inDays(9))).toBe(
      "changed",
    );
    expect(await dueCovers(team.member.userId)).toEqual([]);

    expect(await away(team.member, "handover", team.admin)).toBe("away");
    const second = await due(team.member);
    expect(second).not.toBe(first);
    expect((await claimed(second)).taskId).toBe(taskId);
  });

  it("is seen by the team only, and written by nobody directly", async () => {
    const team = await fullTeam(db, "Private");
    const other = await fullTeam(db, "Nosy");
    await taskFor(team, team.member);
    await away(team.member, "report");
    const absence = await due(team.member);

    for (const person of [other.lead, team.stranger])
      for (const sql of [
        "select id from osirus.team_absences where id = $1",
        "select task_id from osirus.team_covers where absence_id = $1",
      ])
        expect(await db.queryAs(person.userId, sql, [absence]), sql).toEqual(
          [],
        );
    for (const sql of [
      "update osirus.team_absences set until = until + 1 where id = $1",
      "update osirus.team_covers set state = 'reported' where absence_id = $1",
      "delete from osirus.team_covers where absence_id = $1",
    ])
      await expect(
        db.queryAs(team.member.userId, sql, [absence]),
        sql,
      ).rejects.toMatchObject({ code: "42501" });
    // Nor does a person run the AI's part themselves.
    for (const sql of [
      "select osirus.due_covers(null) from (select $1::uuid) one",
      "select osirus.claim_cover($1)",
      "select osirus.finish_cover($1, $1, 1, 'report', 'x', null, 'x', 'x')",
    ])
      await expect(
        db.queryAs(team.member.userId, sql, [absence]),
        sql,
      ).rejects.toThrow("system caller only");
  });
});

describe("which tasks the AI takes up", () => {
  it("is every open one of the absent member, the urgent first", async () => {
    const team = await fullTeam(db, "Which");
    const { lead, admin, member, teamId } = team;
    const normal = await taskFor(team, member);
    const urgent = await taskFor(team, member, { priority: "urgent" });
    const soon = await taskFor(team, member, { dueOn: inDays(1) });
    const blocked = await taskFor(team, member, { priority: "low" });
    await changeTask(lead.userId, teamId, blocked, { state: "blocked" });
    const done = await taskFor(team, member);
    await changeTask(lead.userId, teamId, done, { state: "done" });
    await taskFor(team, admin);
    await taskFor(team, null);
    await away(member, "report");
    const absence = await due(member);

    const taken: string[] = [];
    for (;;) {
      const claim = await claimCover(absence);
      if (claim.kind !== "claimed") {
        expect(claim.kind).toBe("none");
        break;
      }
      taken.push(claim.taskId);
      await finishCover({ absenceId: absence, ...claim }, report());
    }

    expect(taken).toEqual([urgent, soon, normal, blocked]);
  });

  it("is none when the member wants nobody to cover", async () => {
    const team = await fullTeam(db, "Nobody");
    await taskFor(team, team.member);

    await away(team.member, "none");

    expect(await dueCovers(team.member.userId)).toEqual([]);
  });

  it("includes one that is given to the member while they are away", async () => {
    const team = await fullTeam(db, "Later");
    await away(team.member, "report");
    expect(await dueCovers(team.member.userId)).toEqual([]);

    const taskId = await taskFor(team, team.member);

    expect((await claimed(await due(team.member))).taskId).toBe(taskId);
  });

  it("leaves out one that was finished or given away before its turn", async () => {
    const team = await fullTeam(db, "Moved");
    const { lead, admin, member, teamId } = team;
    const given = await taskFor(team, member);
    const finished = await taskFor(team, member);
    await away(member, "report");
    const absence = await due(member);

    await changeTask(lead.userId, teamId, given, {
      assigneeId: admin.userId,
    });
    await changeTask(lead.userId, teamId, finished, { state: "done" });

    expect(await claimCover(absence)).toEqual({ kind: "none" });
    // Opened again, it is due again.
    await changeTask(lead.userId, teamId, finished, { state: "open" });
    expect((await claimed(await due(member))).taskId).toBe(finished);
  });

  it("is none any more once the team is not paid for", async () => {
    const team = await fullTeam(db, "Lapsed");
    await taskFor(team, team.member);
    await away(team.member, "report");
    const absence = await due(team.member);

    await db.raw(
      "update osirus.billing_subscriptions set status = 'past_due' where user_id = $1",
      [team.lead.userId],
    );

    expect(await dueCovers(team.member.userId)).toEqual([]);
    expect(await claimCover(absence)).toEqual({ kind: "none" });
  });
});

describe("each task once per absence", () => {
  it("is not taken up again once there is a report, however often it is asked for", async () => {
    const team = await fullTeam(db, "Once");
    const taskId = await taskFor(team, team.member);
    await away(team.member, "report");
    const absence = await due(team.member);

    expect(await finishCover(await claimed(absence), report())).toBe(
      "reported",
    );

    for (let round = 0; round < 3; round += 1) {
      expect(await dueCovers(null)).not.toContain(absence);
      expect(await claimCover(absence)).toEqual({ kind: "none" });
    }
    expect(await told(team, taskId)).toEqual([
      "LeaOnce hat die Aufgabe angelegt und MiaOnce gegeben",
      "Die KI für MiaOnce hat einen Bericht geschrieben",
    ]);
  });

  it("goes to one of two workers that ask at the same moment", async () => {
    const team = await fullTeam(db, "Two");
    await taskFor(team, team.member);
    await taskFor(team, team.member);
    await away(team.member, "report");
    const absence = await due(team.member);

    const claims = await Promise.all([
      claimCover(absence),
      claimCover(absence),
    ]);

    expect(claims.map((claim) => claim.kind)).toEqual(["claimed", "busy"]);
    expect(claims[1]).toMatchObject({ seconds: 360 });
  });

  it("goes to another worker when the first one died, and is given up after the second", async () => {
    const team = await fullTeam(db, "Died");
    const taskId = await taskFor(team, team.member);
    await away(team.member, "report");
    const absence = await due(team.member);

    const first = await claimed(absence);
    await passTime(absence, "lease_until");
    const second = await claimed(await due(team.member));
    expect(second).toMatchObject({ taskId, attempt: 2 });
    // The first one comes back late: its claim has ended.
    expect(await finishCover(first, report("### Zu spät"))).toBe("lost");

    await passTime(absence, "lease_until");
    const spent = await claimCover(await due(team.member));
    expect(spent).toMatchObject({ kind: "spent", taskId, attempt: 2 });
    expect(await claimCover(absence)).toMatchObject({ kind: "busy" });
    expect(
      await finishCover(
        { absenceId: absence, taskId, attempt: 2 },
        { kind: "failed" },
      ),
    ).toBe("failed");

    expect(await dueCovers(team.member.userId)).toEqual([]);
    expect((await told(team, taskId)).slice(1)).toEqual([
      "Die KI für MiaDied hat es zweimal versucht und keinen Bericht zustande gebracht",
    ]);
  });

  it("waits for its second attempt after the first one failed", async () => {
    const team = await fullTeam(db, "Again");
    const taskId = await taskFor(team, team.member);
    await away(team.member, "report");
    const absence = await due(team.member);

    expect(
      await finishCover(await claimed(absence), {
        kind: "again",
        again: inAnHour(),
      }),
    ).toBe("waiting");

    expect(await dueCovers(team.member.userId)).toEqual([]);
    expect(await claimCover(absence)).toEqual({ kind: "none" });
    await passTime(absence, "due_at");
    expect(await claimed(await due(team.member))).toMatchObject({
      taskId,
      attempt: 2,
    });
    // Nothing is said in the history before it is given up.
    expect(await told(team, taskId)).toHaveLength(1);
  });
});

describe("handing a task to a colleague", () => {
  it("moves it with the report and tells the colleague once", async () => {
    const team = await fullTeam(db, "Hand");
    const taskId = await taskFor(team, team.member);
    await away(team.member, "handover", team.admin);
    const claim = await claimed(await due(team.member));

    expect(await finishCover(claim, report(), notice)).toBe("handed_over");
    expect(await finishCover(claim, report(), notice)).toBe("lost");

    expect(await assigneeOf(team, taskId)).toBe(team.admin.userId);
    expect((await told(team, taskId)).slice(1)).toEqual([
      "Die KI für MiaHand hat einen Bericht geschrieben",
      "Die KI für MiaHand hat die Aufgabe AdamHand übergeben",
    ]);
    expect(await notices(team.admin)).toEqual([
      {
        kind: "team_task",
        title: "Du übernimmst eine Aufgabe",
        team_task_id: taskId,
      },
    ]);
    expect(await notices(team.member)).toEqual([]);
  });

  it("happens without a report too, so that the task does not lie still", async () => {
    const team = await fullTeam(db, "Bare");
    const refused = await taskFor(team, team.member, { priority: "urgent" });
    const failed = await taskFor(team, team.member);
    await away(team.member, "handover", team.admin);
    const absence = await due(team.member);

    const ends = [
      await finishCover(
        await claimed(absence),
        { kind: "refused", again: inAnHour() },
        notice,
      ),
      await finishCover(await claimed(absence), { kind: "failed" }, notice),
    ];

    expect(ends).toEqual(["handed_over", "handed_over"]);
    expect(await assigneeOf(team, refused)).toBe(team.admin.userId);
    expect(await assigneeOf(team, failed)).toBe(team.admin.userId);
    expect((await told(team, refused))[1]).toBe(
      "Die KI für MiaBare konnte die Aufgabe nicht übernehmen: Das Kontingent ist aufgebraucht",
    );
    expect(await notices(team.admin)).toHaveLength(2);
  });

  it("leaves the report on the task when the colleague has left the team", async () => {
    const team = await fullTeam(db, "Left");
    const taskId = await taskFor(team, team.member);
    await away(team.member, "handover", team.admin);
    const claim = await claimed(await due(team.member));

    await db.queryAs(
      team.lead.userId,
      "delete from osirus.team_members where user_id = $1",
      [team.admin.userId],
    );

    expect(await finishCover(claim, report(), notice)).toBe("reported");
    expect(await assigneeOf(team, taskId)).toBe(team.member.userId);
  });

  it("ends when two colleagues are away and named each other", async () => {
    const team = await fullTeam(db, "Circle");
    const { admin, member } = team;
    const taskId = await taskFor(team, member);
    await away(member, "handover", admin);
    const first = await claimed(await due(member));
    // Not possible any more to name a person who is away, but the other way
    // round a colleague goes away after they were named.
    await comeBack(admin.userId);
    await db.raw(
      `insert into osirus.team_absences (team_id, user_id, until, cover, cover_id)
       values ($1, $2, $3, 'handover', $4)`,
      [team.teamId, admin.userId, inDays(3), member.userId],
    );

    await finishCover(first, report(), notice);
    await finishCover(await claimed(await due(admin)), report(), notice);

    expect(await assigneeOf(team, taskId)).toBe(member.userId);
    expect(await dueCovers(member.userId)).toEqual([]);
    expect(await dueCovers(admin.userId)).toEqual([]);
  });
});

describe("a used-up budget", () => {
  it("is said once in the history, and the task is tried again when there is budget", async () => {
    const team = await fullTeam(db, "Budget");
    const taskId = await taskFor(team, team.member);
    await away(team.member, "report");
    const absence = await due(team.member);
    const refusal = () => ({ kind: "refused", again: inAnHour() }) as const;

    expect(await finishCover(await claimed(absence), refusal())).toBe(
      "waiting",
    );
    expect(await dueCovers(team.member.userId)).toEqual([]);
    await passTime(absence, "due_at");
    // Refused again; not an attempt that failed, however often.
    for (let round = 0; round < 3; round += 1) {
      const again = await claimed(await due(team.member));
      expect(again.attempt).toBe(1);
      await finishCover(again, refusal());
      await passTime(absence, "due_at");
    }
    await finishCover(await claimed(await due(team.member)), report());

    expect((await told(team, taskId)).slice(1)).toEqual([
      "Die KI für MiaBudget konnte die Aufgabe nicht übernehmen: Das Kontingent ist aufgebraucht",
      "Die KI für MiaBudget hat einen Bericht geschrieben",
    ]);
  });
});

describe("coming back", () => {
  it("stops what has not begun; what is being written is kept, but no task moves", async () => {
    const team = await fullTeam(db, "Back");
    const running = await taskFor(team, team.member, { priority: "urgent" });
    const waiting = await taskFor(team, team.member);
    await away(team.member, "handover", team.admin);
    const absence = await due(team.member);
    const claim = await claimed(absence);

    expect(await comeBack(team.member.userId)).toBe(true);
    expect(await comeBack(team.member.userId)).toBe(false);

    expect(await claimCover(absence)).toEqual({ kind: "none" });
    expect(await finishCover(claim, report(), notice)).toBe("reported");
    expect(await assigneeOf(team, running)).toBe(team.member.userId);
    expect(await told(team, waiting)).toHaveLength(1);
    expect(await notices(team.admin)).toEqual([]);
  });

  it("shows what was done until it has been read, and only to the member", async () => {
    const team = await fullTeam(db, "Seen");
    const { admin, member } = team;
    const first = await taskFor(team, member, {
      title: "Zuerst",
      priority: "urgent",
    });
    const second = await taskFor(team, member, {
      title: "Dann",
      priority: "high",
    });
    const third = await taskFor(team, member, { title: "Zuletzt" });
    await away(member, "report");
    const absence = await due(member);
    await finishCover(await claimed(absence), report());
    await finishCover(await claimed(absence), {
      kind: "refused",
      again: inAnHour(),
    });
    await finishCover(await claimed(absence), { kind: "failed" });

    const expected = [
      { taskId: first, title: "Zuerst", outcome: "reported" },
      { taskId: second, title: "Dann", outcome: "refused" },
      { taskId: third, title: "Zuletzt", outcome: "failed" },
    ];
    expect(await coveredTasks(member.userId)).toMatchObject(expected);
    expect(await coveredTasks(admin.userId)).toEqual([]);

    // Read while still away: it stays until the member is back.
    await markCoverSeen(member.userId);
    expect(await coveredTasks(member.userId)).toHaveLength(3);
    await comeBack(member.userId);
    await markCoverSeen(admin.userId);
    expect(await coveredTasks(member.userId)).toMatchObject(expected);
    await markCoverSeen(member.userId);
    expect(await coveredTasks(member.userId)).toEqual([]);
  });

  it("tells a task that was taken up twice by its last time", async () => {
    const team = await fullTeam(db, "Twice");
    const taskId = await taskFor(team, team.member);
    await away(team.member, "report");
    await finishCover(await claimed(await due(team.member)), {
      kind: "failed",
    });
    await away(team.member, "handover", team.admin);
    await finishCover(await claimed(await due(team.member)), report(), notice);

    expect(await coveredTasks(team.member.userId)).toEqual([
      {
        taskId,
        title: "Angebot schreiben",
        state: "open",
        outcome: "handed_over",
        colleagueId: team.admin.userId,
      },
    ]);
  });
});

describe("the people of an absence", () => {
  it("take it along when they leave, and their account can be deleted", async () => {
    const team = await fullTeam(db, "Ends");
    const { lead, admin, member, teamId } = team;
    const taskId = await taskFor(team, member);
    await away(member, "handover", admin);
    const claim = await claimed(await due(member));
    await finishCover(claim, report(), notice);

    await deleteAccount(member as never, { endSubscription: true });

    expect(
      await db.raw("select 1 from osirus.team_absences where team_id = $1", [
        teamId,
      ]),
    ).toEqual([]);
    expect(await told(team, taskId)).toEqual([
      "LeaEnds hat die Aufgabe angelegt",
      "Die KI für ein ehemaliges Mitglied hat einen Bericht geschrieben",
      "Die KI für ein ehemaliges Mitglied hat die Aufgabe AdamEnds übergeben",
    ]);
    expect(await assigneeOf(team, taskId)).toBe(admin.userId);
    expect(await notices(admin)).toHaveLength(1);

    // Deleting the task takes the notice about it along.
    await db.queryAs(
      lead.userId,
      "delete from osirus.team_tasks where id = $1",
      [taskId],
    );
    expect(await notices(admin)).toEqual([]);
  });
});
