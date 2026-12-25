import { randomUUID } from "node:crypto";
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
import { liveLimits } from "../src/lib/live/limits";
import type { Deal } from "../src/lib/live/plan";
import {
  addCost,
  beginStep,
  claimStart,
  closeStale,
  createSession,
  demoAgainAt,
  endSession,
  finishTask,
  giveBack,
  loadSession,
  LOG_LENGTH,
  machineReady,
  openSession,
  personDecides,
  personRetries,
  personSays,
  recordStep,
  takeApproved,
  takeControl,
  takeLease,
  viewOf,
  waitForPerson,
  type LiveRow,
  type Pending,
} from "../src/lib/live/store";

const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));
vi.mock("server-only", () => ({}));
vi.mock("../src/lib/db/client", () => ({
  queryAs: (u: string, t: string, p?: unknown[]) => holder.db!.queryAs(u, t, p),
  querySystem: (t: string, p?: unknown[]) => holder.db!.querySystem(t, p),
}));

let db: TestDatabase;
type Person = Awaited<ReturnType<TestDatabase["seedTenant"]>>;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.raw("delete from osirus.live_sessions");
});

const begin = (person: Person, plan = "pro") =>
  createSession(person, {
    goal: "Finde den nächsten Zug nach Rom",
    plan,
    limits: liveLimits(plan),
    width: 1024,
    height: 640,
  });

/** A session whose computer runs and whose stream holds it. */
async function running(person: Person, plan = "pro") {
  const { id } = (await begin(person, plan))!;
  await claimStart(person, id);
  await machineReady(person, id, new Date(Date.now() + 300_000));
  const { row, lease } = (await takeLease(person, id))!;
  return {
    id,
    lease,
    row,
    at: (revision: number) => ({ id, lease, revision }),
  };
}

const deal = (deed: string): Deal => ({
  command: {
    do: "click",
    x: 10,
    y: 20,
    expect: { url: "https://a.example/", mark: "m", spot: "s", load: "l" },
  },
  move: { kind: "click", text: "Klickt", at: { x: 10, y: 20, box: null } },
  note: 'click button "Absenden"',
  deed,
});
const approval = (
  id = randomUUID(),
): Extract<Pending, { type: "approval" }> => ({
  id,
  type: "approval",
  deal: deal("Klick auf „Absenden“"),
  card: {
    deed: "Klick auf „Absenden“",
    outcome: "Osirus würde damit etwas abschicken.",
    page: "Kontakt",
    beside: null,
    recipient: null,
    fields: [],
  },
});
const notesOf = (row: LiveRow | null) =>
  (row?.log ?? []).flatMap((entry) => entry.note ?? []);

describe("the sessions of a person", () => {
  it("lets a person have one open session at a time, and another person their own", async () => {
    const anna = await db.seedTenant("live-one-a");
    const ben = await db.seedTenant("live-one-b");

    const first = await begin(anna);
    const second = await begin(anna);
    const other = await begin(ben);

    expect(first).not.toBeNull();
    expect(second).toBeNull();
    expect(other).not.toBeNull();
    expect((await openSession(anna))?.id).toBe(first?.id);
  });

  it("does not let another person read or steer my session", async () => {
    const mine = await db.seedTenant("live-mine");
    const stranger = await db.seedTenant("live-stranger");
    const { id, at } = await running(mine);
    const waiting = approval();
    await waitForPerson(mine, at(1), waiting, []);
    const before = await loadSession(mine, id);

    const tries = [
      await loadSession(stranger, id),
      await takeLease(stranger, id),
      await personSays(stranger, id, "Mach etwas anderes"),
      await personDecides(stranger, id, waiting.id, true),
      await takeControl(stranger, id),
      await giveBack(stranger, id),
      await endSession(stranger, id, "stopped"),
    ];
    await addCost(stranger, id, 5);

    expect(tries).toEqual(tries.map(() => null));
    expect(await loadSession(mine, id)).toEqual(before);
  });

  it("hides the rows from everybody else in the database itself", async () => {
    const mine = await db.seedTenant("live-rls-a");
    const stranger = await db.seedTenant("live-rls-b");
    await begin(mine);

    const seen = await db.queryAs<{ id: string }>(
      stranger.userId,
      "select id from osirus.live_sessions",
    );
    const own = await db.queryAs<{ id: string }>(
      mine.userId,
      "select id from osirus.live_sessions",
    );

    expect(seen).toHaveLength(0);
    expect(own).toHaveLength(1);
  });
});

describe("the free demo", () => {
  const age = (id: string, hours: number) =>
    db.raw(
      `update osirus.live_sessions
          set created_at = now() - make_interval(hours => $2),
              started_at = started_at - make_interval(hours => $2)
        where id = $1`,
      [id, hours],
    );

  it("starts once in 24 hours, counted from its start", async () => {
    const free = await db.seedTenant("live-demo");
    const { id } = await running(free, "free");
    await endSession(free, id, "time");

    const again = await begin(free, "free");
    const next = await demoAgainAt(free);
    await age(id, 25);
    const dayAfter = await begin(free, "free");

    expect(again).toBeNull();
    expect(next!.getTime() - Date.now()).toBeGreaterThan(23.9 * 3_600_000);
    expect(next!.getTime() - Date.now()).toBeLessThan(24.1 * 3_600_000);
    expect(dayAfter?.demo).toBe(true);
  });

  it("is not used up by a computer that never started, but only three times", async () => {
    const free = await db.seedTenant("live-demo-fail");
    const starts = [];
    for (let i = 0; i < 4; i++) {
      const row = await begin(free, "free");
      starts.push(row !== null);
      if (row) await endSession(free, row.id, "failed");
    }

    expect(starts).toEqual([true, true, true, false]);
    expect(await demoAgainAt(free)).not.toBeNull();
  });

  it("does not limit how often somebody with a paid plan starts", async () => {
    const paid = await db.seedTenant("live-paid");
    for (let i = 0; i < 4; i++)
      await endSession(paid, (await running(paid, "pro")).id, "stopped");

    expect(await begin(paid, "pro")).not.toBeNull();
    expect(await demoAgainAt(paid)).toBeNull();
  });
});

describe("steps and limits", () => {
  it("counts steps up to the limit and refuses the next one", async () => {
    const person = await db.seedTenant("live-steps");
    const { at, row } = await running(person, "free");

    const taken = [];
    for (let i = 0; i <= row.max_steps; i++)
      taken.push(await beginStep(person, at(1), []));

    expect(taken.slice(0, -1).every(Boolean)).toBe(true);
    expect(taken.at(-1)).toBeNull();
    expect(taken.at(-2)?.steps).toBe(row.max_steps);
  });

  it("refuses a step once the budget of the session is spent", async () => {
    const person = await db.seedTenant("live-cost");
    const { id, at, row } = await running(person);
    await addCost(person, id, row.max_cost_usd - 0.001);

    const last = await beginStep(person, at(1), []);
    await addCost(person, id, 0.001);

    expect(last).not.toBeNull();
    expect(await beginStep(person, at(1), [])).toBeNull();
  });

  it("refuses everything after the time is up", async () => {
    const person = await db.seedTenant("live-time");
    const { id, at } = await running(person);
    await db.raw(
      "update osirus.live_sessions set ends_at = now() - interval '1 second' where id = $1",
      [id],
    );

    expect(await beginStep(person, at(1), [])).toBeNull();
    expect(await recordStep(person, at(1), [])).toBeNull();
  });

  it("keeps the latest entries of a long session", async () => {
    const person = await db.seedTenant("live-log");
    const { at } = await running(person);
    let row: LiveRow | null = null;
    for (let i = 1; i <= LOG_LENGTH + 5; i++)
      row = await recordStep(person, at(1), [{ by: "osirus", note: `n${i}` }]);

    expect(row?.log).toHaveLength(LOG_LENGTH);
    expect(notesOf(row)[0]).toBe("n6");
    expect(notesOf(row).at(-1)).toBe(`n${LOG_LENGTH + 5}`);
  });
});

describe("the word of the person", () => {
  it("comes before a step that was planned without it", async () => {
    const person = await db.seedTenant("live-word");
    const { id, at } = await running(person);
    await beginStep(person, at(1), []);

    const corrected = await personSays(
      person,
      id,
      "Nicht Rom, sondern Mailand",
    );
    const late = await recordStep(person, at(1), [{ by: "osirus", text: "x" }]);
    const next = await beginStep(person, at(corrected!.revision), []);

    expect(late).toBeNull();
    expect(next?.log.at(-1)).toEqual({
      by: "person",
      text: "Du: „Nicht Rom, sondern Mailand“",
      note: "Nicht Rom, sondern Mailand",
    });
  });

  it("stops Osirus while the person holds the controls", async () => {
    const person = await db.seedTenant("live-control");
    const { id, at } = await running(person);
    await waitForPerson(person, at(1), approval(), []);

    const taken = await takeControl(person, id);
    const meanwhile = [
      await beginStep(person, at(1), []),
      await beginStep(person, at(taken!.revision), []),
      await recordStep(person, at(taken!.revision), []),
    ];
    const back = await giveBack(person, id);
    const next = await beginStep(person, at(back!.revision), []);

    expect(viewOf(taken!)).toMatchObject({ state: "person", pending: null });
    expect(meanwhile).toEqual([null, null, null]);
    expect(viewOf(next!).state).toBe("acting");
    expect(notesOf(next).at(-1)).toMatch(/used the controls/);
  });

  it("gives the controls back together with a sentence", async () => {
    const person = await db.seedTenant("live-say-back");
    const { id } = await running(person);
    await takeControl(person, id);

    const said = await personSays(person, id, "Jetzt weiter");

    expect(viewOf(said!).state).toBe("acting");
  });

  it("goes on after the result when the person asks for more", async () => {
    const person = await db.seedTenant("live-more");
    const { id, at } = await running(person);
    const done = await finishTask(
      person,
      at(1),
      { text: "Der Zug fährt um 9 Uhr.", url: "https://bahn.example/" },
      [],
    );

    const more = await personSays(person, id, "Und zurück?");

    expect(viewOf(done!)).toMatchObject({
      state: "done",
      result: { text: "Der Zug fährt um 9 Uhr.", url: "https://bahn.example/" },
    });
    expect(viewOf(more!)).toMatchObject({ state: "acting", result: null });
  });

  it("leaves the session to the newest window of the person", async () => {
    const person = await db.seedTenant("live-windows");
    const { id, at } = await running(person);

    const newer = await takeLease(person, id);

    expect(await beginStep(person, at(1), [])).toBeNull();
    expect(
      await beginStep(person, { id, lease: newer!.lease, revision: 1 }, []),
    ).not.toBeNull();
  });
});

describe("an approval", () => {
  it("allows exactly the action that was shown, and only once", async () => {
    const person = await db.seedTenant("live-approve");
    const { id, at } = await running(person);
    const shown = approval();
    await waitForPerson(person, at(1), shown, []);

    const allowed = await personDecides(person, id, shown.id, true);
    const twice = await personDecides(person, id, shown.id, true);
    const now = at(allowed!.revision);
    const first = await takeApproved(person, now, shown.id);
    const second = await takeApproved(person, now, shown.id);

    expect(allowed?.approved).toEqual({ id: shown.id, deal: shown.deal });
    expect(twice).toBeNull();
    expect([first, second]).toEqual([true, false]);
  });

  it("does not count for another action than the one on the screen", async () => {
    const person = await db.seedTenant("live-approve-other");
    const { id, at } = await running(person);
    await waitForPerson(person, at(1), approval(), []);

    const old = await personDecides(person, id, randomUUID(), true);

    expect(old).toBeNull();
    expect((await loadSession(person, id))?.approved).toBeNull();
  });

  it("falls away when the person says something else", async () => {
    const person = await db.seedTenant("live-approve-word");
    const { id, at } = await running(person);
    const shown = approval();
    await waitForPerson(person, at(1), shown, []);

    const said = await personSays(person, id, "Warte, erst den Text ändern");
    const late = await personDecides(person, id, shown.id, true);

    expect(said?.pending).toBeNull();
    expect(late).toBeNull();
  });

  it("falls away when it was given and then the person takes over", async () => {
    const person = await db.seedTenant("live-approve-control");
    const { id, at } = await running(person);
    const shown = approval();
    await waitForPerson(person, at(1), shown, []);
    const allowed = await personDecides(person, id, shown.id, true);

    const taken = await takeControl(person, id);

    expect(taken?.approved).toBeNull();
    expect(await takeApproved(person, at(allowed!.revision), shown.id)).toBe(
      false,
    );
  });

  it("that is refused carries nothing out and is remembered", async () => {
    const person = await db.seedTenant("live-refuse");
    const { id, at } = await running(person);
    const shown = approval();
    await waitForPerson(person, at(1), shown, []);

    const refused = await personDecides(person, id, shown.id, false);

    expect(refused?.approved).toBeNull();
    expect(viewOf(refused!).state).toBe("acting");
    expect(viewOf(refused!).log.at(-1)?.text).toBe(
      "Du hast abgelehnt: Klick auf „Absenden“",
    );
    expect(notesOf(refused).at(-1)).toMatch(/REFUSED.*"Absenden"/);
  });

  it("never lets the words of a page appear as words of the person", async () => {
    const person = await db.seedTenant("live-approve-note");
    const { id, at } = await running(person);
    const shown = approval();
    await waitForPerson(person, at(1), shown, []);

    const allowed = await personDecides(person, id, shown.id, true);

    expect(
      allowed?.log.filter((entry) => entry.by === "person" && entry.note),
    ).toEqual([]);
  });

  it("cannot be given for a question, which only takes an answer or a retry", async () => {
    const person = await db.seedTenant("live-question");
    const { id, at } = await running(person);
    const question = { id: randomUUID(), type: "question", text: "Wohin?" };
    await waitForPerson(person, at(1), question as Pending, []);

    const allowed = await personDecides(person, id, question.id, true);
    const retried = await personRetries(person, id, question.id);
    const said = await personSays(person, id, "Nach Rom");
    const failure = { ...question, id: randomUUID(), retry: true } as Pending;
    await waitForPerson(person, at(said!.revision), failure, []);
    const again = await personRetries(person, id, failure.id);

    expect([allowed, retried]).toEqual([null, null]);
    expect(again?.pending).toBeNull();
  });
});

describe("the end", () => {
  it("is final: nothing moves an ended session", async () => {
    const person = await db.seedTenant("live-end");
    const { id, at } = await running(person);
    const ended = await endSession(person, id, "stopped");

    const after = [
      await endSession(person, id, "time"),
      await personSays(person, id, "Weiter"),
      await takeControl(person, id),
      await beginStep(person, at(1), []),
      await takeLease(person, id),
    ];

    expect(viewOf(ended!)).toMatchObject({
      state: "ended",
      end: { reason: "stopped", text: "Du hast die Sitzung beendet." },
    });
    expect(after).toEqual([null, null, null, null, null]);
  });

  it("comes for a computer that got ready after the person had stopped", async () => {
    const person = await db.seedTenant("live-late");
    const { id } = (await begin(person))!;
    await claimStart(person, id);
    await endSession(person, id, "stopped");

    expect(await machineReady(person, id, new Date())).toBeNull();
  });

  it("closes what was left behind and says why", async () => {
    const person = await db.seedTenant("live-stale");
    const reasons: Record<string, string> = {
      "ends_at = now() - interval '1 minute'": "time",
      "machine_until = now() - interval '1 minute'": "idle",
      "machine = 'starting', machine_at = now() - interval '5 minutes'":
        "failed",
      "machine = 'none', machine_until = null, ends_at = null, created_at = now() - interval '11 minutes'":
        "idle",
    };

    const found: Record<string, string | null | undefined> = {};
    for (const change of Object.keys(reasons)) {
      const { id } = await running(person);
      await db.raw(`update osirus.live_sessions set ${change} where id = $1`, [
        id,
      ]);
      const closed = await closeStale(person);
      expect(closed).toEqual([id]);
      found[change] = (await loadSession(person, id))?.end_reason;
    }
    const alive = await running(person);

    expect(found).toEqual(reasons);
    expect(await closeStale(person)).toEqual([]);
    expect((await openSession(person))?.id).toBe(alive.id);
  });

  it("starts the computer from one place only", async () => {
    const person = await db.seedTenant("live-claim");
    const { id } = (await begin(person))!;

    const claims = [await claimStart(person, id), await claimStart(person, id)];

    expect(claims).toEqual([true, false]);
  });
});

it("can run its migration a second time without losing anything", async () => {
  const { readFile } = await import("node:fs/promises");
  const person = await db.seedTenant("live-migration");
  const { id } = await running(person);

  await db.pg.exec(
    await readFile("db/migrations/051_live_sessions.sql", "utf8"),
  );

  expect((await loadSession(person, id))?.id).toBe(id);
});
