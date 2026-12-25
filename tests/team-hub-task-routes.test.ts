import {
  afterAll,
  afterEach,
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

// The routes for tasks and for being away, as the screens call them: what
// they answer, who hears of a change, and when the AI is sent for. The
// database is real; the session and the platform's queue are stubs.

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  person: null as TestIdentity | null,
  sent: [] as Array<{
    topic: string;
    message: { absenceId?: string };
    options: { idempotencyKey: string; retentionSeconds: number };
  }>,
  queueDown: false,
}));

vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));
vi.mock("../src/lib/product/session", () => ({
  loadProductSession: async () =>
    holder.person
      ? {
          user: { id: holder.person.userId, email: "p@firma.example" },
          identity: holder.person,
        }
      : null,
}));
vi.mock("@vercel/queue", () => ({
  QueueClient: class {
    async send(topic: string, message: never, options: never) {
      if (holder.queueDown) throw new Error("queue down");
      holder.sent.push({ topic, message, options });
    }
  },
}));

const tasks = await import("../src/app/api/teams/tasks/route");
const task = await import("../src/app/api/teams/tasks/[taskId]/route");
const comments =
  await import("../src/app/api/teams/tasks/[taskId]/comments/route");
const absence = await import("../src/app/api/teams/absence/route");
const { loadTask } = await import("../src/lib/teams/tasks");
const { armCovers } = await import("../src/lib/teams/cover-wake");
const { today } = await import("../src/lib/teams/words");
const { listNotifications } = await import("../src/lib/product/notifications");

type Team = Awaited<ReturnType<typeof fullTeam>>;
type Answer = {
  status: number;
  error?: string;
  message?: string;
  task?: { id: string };
};

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(() => {
  vi.stubEnv("VERCEL", "1");
  holder.person = null;
  holder.sent = [];
  holder.queueDown = false;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const as = (who: TestIdentity) => {
  holder.person = who;
};

const request = (
  method: string,
  body?: unknown,
  origin = "https://osirus.test",
) =>
  new Request("https://osirus.test/api/teams", {
    method,
    headers: {
      origin,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const read = async (response: Response): Promise<Answer> => ({
  ...((await response.json()) as Record<string, unknown>),
  status: response.status,
});
const on = (taskId: string) => ({ params: Promise.resolve({ taskId }) });

const api = {
  create: async (body: Record<string, unknown>) =>
    read(await tasks.POST(request("POST", body))),
  change: async (taskId: string, body: Record<string, unknown>) =>
    read(await task.PATCH(request("PATCH", body), on(taskId))),
  remove: async (taskId: string) =>
    read(await task.DELETE(request("DELETE"), on(taskId))),
  comment: async (taskId: string, body: string) =>
    read(await comments.POST(request("POST", { body }), on(taskId))),
  goAway: async (body: Record<string, unknown>) =>
    read(await absence.POST(request("POST", body))),
  comeBack: async () => read(await absence.DELETE(request("DELETE"))),
  seen: async () => read(await absence.PATCH(request("PATCH", { seen: true }))),
};

const inDays = (days: number) =>
  today(new Date(Date.now() + days * 86_400_000));

/** A task by the lead for the member. */
async function given(team: Team, values: Record<string, unknown> = {}) {
  as(team.lead);
  const created = await api.create({
    title: "Angebot schreiben",
    assigneeId: team.member.userId,
    ...values,
  });
  expect(created.status).toBe(201);
  return created.task!.id;
}

const inbox = async (who: TestIdentity) =>
  (await listNotifications(who)).map((entry) => ({
    title: entry.title,
    body: entry.body,
    opens: entry.teamTaskId,
  }));

const absenceOf = async (who: TestIdentity) =>
  (
    await db.raw<{ id: string }>(
      "select id from osirus.team_absences where user_id = $1 and ended_at is null",
      [who.userId],
    )
  )[0]!.id;

describe("creating and changing tasks", () => {
  it("stores what was typed, tidied up, with defaults for the rest", async () => {
    const team = await fullTeam(db, "Store");
    as(team.member);

    const created = await api.create({
      title: "  Angebot \n schreiben ",
      detail: "Für die Schule.\r\n\r\nBis März.\u0000  ",
      dueOn: "2027-03-01",
    });

    const stored = await loadTask(
      team.member.userId,
      team.teamId,
      created.task!.id,
    );
    expect(stored!.task).toMatchObject({
      title: "Angebot schreiben",
      detail: "Für die Schule.\n\nBis März.",
      state: "open",
      priority: "normal",
      dueOn: "2027-03-01",
      assigneeId: null,
      createdBy: team.member.userId,
      covering: false,
    });
  });

  it("refuses what is no task, no day or no change", async () => {
    const team = await fullTeam(db, "Input");
    const taskId = await given(team);

    for (const body of [
      {},
      { title: "   " },
      { title: "x".repeat(161) },
      { title: "Gut", dueOn: "2027-02-30" },
      { title: "Gut", priority: "egal" },
      { title: "Gut", assigneeId: "jemand" },
    ])
      expect((await api.create(body)).status, JSON.stringify(body)).toBe(400);
    for (const body of [{}, { state: "vielleicht" }, { title: "" }])
      expect(
        (await api.change(taskId, body)).status,
        JSON.stringify(body),
      ).toBe(400);
    expect((await api.comment(taskId, "  \n ")).status).toBe(400);
    expect((await api.change("keine-aufgabe", { state: "done" })).status).toBe(
      404,
    );
  });

  it("needs a signed-in member on a paid seat, from Osirus itself", async () => {
    const team = await fullTeam(db, "Door");
    const taskId = await given(team);

    holder.person = null;
    expect((await api.create({ title: "Wer?" })).status).toBe(401);
    as(team.member);
    expect(
      (
        await task.PATCH(
          request("PATCH", { state: "done" }, "https://fremd.example"),
          on(taskId),
        )
      ).status,
    ).toBe(403);
    as(team.stranger);
    expect(await api.create({ title: "Mein Plan" })).toMatchObject({
      status: 404,
      error: "no_team",
    });
    await db.raw(
      "update osirus.billing_subscriptions set status = 'past_due' where user_id = $1",
      [team.lead.userId],
    );
    as(team.member);
    for (const answer of [
      await api.create({ title: "Noch eine" }),
      await api.change(taskId, { state: "done" }),
      await api.comment(taskId, "Hallo"),
    ]) {
      expect(answer).toMatchObject({ status: 409, error: "team_idle" });
      expect(answer.message).toBeTruthy();
    }
  });

  it("never reaches a task of another team", async () => {
    const team = await fullTeam(db, "Ours");
    const other = await fullTeam(db, "Theirs");
    const taskId = await given(team);

    as(other.lead);
    for (const answer of [
      await api.change(taskId, { title: "Unseres" }),
      await api.comment(taskId, "Hallo"),
      await api.remove(taskId),
    ])
      expect(answer).toMatchObject({ status: 404, error: "not_found" });
    expect(
      await api.create({
        title: "Für euch",
        assigneeId: team.member.userId,
      }),
    ).toMatchObject({ status: 409, error: "no_member" });
  });

  it("lets only its creator and the admins delete a task", async () => {
    const team = await fullTeam(db, "Remove");
    const taskId = await given(team);

    as(team.member);
    expect(await api.remove(taskId)).toMatchObject({
      status: 403,
      error: "not_yours",
    });
    as(team.admin);
    expect((await api.remove(taskId)).status).toBe(200);
    expect((await api.remove(taskId)).status).toBe(404);
  });
});

describe("who hears of a change", () => {
  it("is the person who gets the task, with the way to it", async () => {
    const team = await fullTeam(db, "Give");
    const taskId = await given(team);

    expect(await inbox(team.member)).toEqual([
      {
        title: "LeaGive hat dir eine Aufgabe gegeben",
        body: "Angebot schreiben",
        opens: taskId,
      },
    ]);

    as(team.member);
    await api.change(taskId, { state: "in_progress" });
    await api.change(taskId, { assigneeId: team.admin.userId });

    expect(await inbox(team.member)).toHaveLength(1);
    expect(await inbox(team.admin)).toMatchObject([
      { title: "MiaGive hat dir eine Aufgabe gegeben" },
    ]);
  });

  it("is nobody when people take a task themselves", async () => {
    const team = await fullTeam(db, "Self");
    const taskId = await given(team, { assigneeId: null });

    as(team.member);
    await api.change(taskId, { assigneeId: team.member.userId });

    expect(await inbox(team.member)).toEqual([]);
    expect(await inbox(team.lead)).toEqual([]);
  });

  it("is whoever has or created the task when someone comments", async () => {
    const team = await fullTeam(db, "Talk");
    const taskId = await given(team);

    as(team.member);
    expect((await api.comment(taskId, "Wann genau?")).status).toBe(201);

    expect(await inbox(team.lead)).toEqual([
      {
        title: "MiaTalk hat „Angebot schreiben“ kommentiert",
        body: "Wann genau?",
        opens: taskId,
      },
    ]);
    expect(await inbox(team.member)).toHaveLength(1);
    expect(await inbox(team.admin)).toEqual([]);
  });
});

describe("going away and coming back", () => {
  it("says in plain words why it is not possible", async () => {
    const team = await fullTeam(db, "Why");
    const { member, admin } = team;
    as(member);

    expect(
      await api.goAway({ until: inDays(-2), cover: "none" }),
    ).toMatchObject({
      status: 409,
      error: "past",
      message:
        "Dieser Tag ist schon vorbei. Wähle heute oder einen späteren Tag.",
    });
    expect(
      await api.goAway({ until: inDays(3), cover: "handover" }),
    ).toMatchObject({ status: 409, error: "no_colleague" });
    expect((await api.goAway({ until: "morgen", cover: "none" })).status).toBe(
      400,
    );
    as(admin);
    await api.goAway({ until: inDays(3), cover: "none" });
    as(member);
    expect(
      await api.goAway({
        until: inDays(3),
        cover: "handover",
        colleagueId: admin.userId,
      }),
    ).toMatchObject({ status: 409, error: "colleague_away" });
    as(team.stranger);
    expect(await api.goAway({ until: inDays(3), cover: "none" })).toMatchObject(
      { status: 404, error: "no_team" },
    );
  });

  it("sends the AI at once when there is something to do, and not otherwise", async () => {
    const team = await fullTeam(db, "Start");
    await given(team);
    as(team.admin);
    await api.goAway({ until: inDays(3), cover: "report" });
    as(team.member);
    await api.goAway({ until: inDays(3), cover: "none" });
    expect(holder.sent).toEqual([]);

    expect(
      (await api.goAway({ until: inDays(3), cover: "report" })).status,
    ).toBe(200);

    expect(holder.sent).toHaveLength(1);
    expect(holder.sent[0]).toMatchObject({
      topic: "bot-routines",
      message: { absenceId: await absenceOf(team.member) },
    });
    // The message names the absence and nothing else.
    expect(Object.keys(holder.sent[0]!.message)).toEqual(["absenceId"]);
  });

  it("sends the AI for a task that is given to someone away, or opened again", async () => {
    const team = await fullTeam(db, "While");
    as(team.member);
    await api.goAway({ until: inDays(3), cover: "report" });
    const away = await absenceOf(team.member);
    expect(holder.sent).toEqual([]);

    const taskId = await given(team);
    expect(holder.sent.map((one) => one.message.absenceId)).toEqual([away]);

    await api.change(taskId, { state: "done" });
    await api.change(taskId, { title: "Angebot schreiben, neu" });
    expect(holder.sent).toHaveLength(1);
    await api.change(taskId, { state: "open" });
    expect(holder.sent).toHaveLength(2);
    // Each time a message of its own, or the queue would drop the second.
    expect(
      new Set(holder.sent.map((one) => one.options.idempotencyKey)).size,
    ).toBe(2);
  });

  it("stands even when the queue is down; the next hourly round catches up", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const team = await fullTeam(db, "Down");
    await given(team);
    holder.queueDown = true;
    as(team.member);

    expect(
      (await api.goAway({ until: inDays(3), cover: "report" })).status,
    ).toBe(200);
    const away = await absenceOf(team.member);
    expect(holder.sent).toEqual([]);

    holder.queueDown = false;
    const now = new Date();
    await armCovers(now);
    await armCovers(now);

    const mine = holder.sent.filter((one) => one.message.absenceId === away);
    expect(mine.length).toBe(2);
    // The same message in the same hour: the queue delivers it once.
    expect(new Set(mine.map((one) => one.options.idempotencyKey)).size).toBe(1);
  });

  it("ends when the member is back, and what was done is put away once read", async () => {
    const team = await fullTeam(db, "Home");
    as(team.member);
    await api.goAway({ until: inDays(3), cover: "none" });

    expect((await api.comeBack()).status).toBe(200);
    expect((await api.comeBack()).status).toBe(200);
    expect((await api.seen()).status).toBe(200);

    expect(
      await db.raw(
        `select seen_at is not null as seen, ended_at is not null as ended
           from osirus.team_absences where user_id = $1`,
        [team.member.userId],
      ),
    ).toEqual([{ seen: true, ended: true }]);
  });
});
