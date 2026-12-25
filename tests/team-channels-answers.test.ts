import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHANNEL_LIMITS } from "../src/lib/teams/channel-types";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";
import {
  clockOf,
  generalChannel,
  post,
  say,
  storedMessage,
} from "./helpers/team-channels";
import { fullTeam, storeSubscription } from "./helpers/team-hub";

// Asking the AI in a channel, as the database keeps it (migration 053): one
// answer per question, one worker at a time for each person, and an end to
// every answer, whatever happens to the worker or to whoever asked.

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
}, 120000);

afterAll(async () => {
  await db.close();
});

async function talkingTeam(label: string) {
  const team = await fullTeam(db, label);
  return { ...team, general: await generalChannel(db, team.teamId) };
}

/** Ask, and get the id of the answer that is to come. */
async function ask(
  person: TestIdentity,
  channel: string,
  body = "@Osirus was ist offen?",
  thread?: string,
) {
  const posted = await post(db, person, channel, body, { asks: true, thread });
  return { question: posted.message!, answer: posted.answer! };
}

type Claim = {
  outcome: string;
  answer: string | null;
  attempt: number;
  seconds: number;
};

const claim = async (person: TestIdentity) =>
  (
    await db.querySystem<Claim>("select * from osirus.claim_team_answer($1)", [
      person.userId,
    ])
  )[0]!;

const finish = async (
  answer: string,
  attempt: number,
  result: string,
  text: string | null = null,
  againIn: number | null = null,
) =>
  (
    await db.querySystem<{ outcome: string }>(
      `select osirus.finish_team_answer($1, $2, $3, $4,
                now() + make_interval(secs => $5::int)) as outcome`,
      [answer, attempt, result, text, againIn],
    )
  )[0]!.outcome;

const due = async () =>
  (
    await db.querySystem<{ person: string }>(
      "select person from osirus.due_team_answers()",
    )
  ).map((row) => row.person);

const stop = async (person: TestIdentity, answer: string) =>
  (
    await db.queryAs<{ done: boolean }>(
      person.userId,
      "select osirus.stop_team_answer($1) as done",
      [answer],
    )
  )[0]!.done;

const repeat = async (person: TestIdentity, answer: string) =>
  (
    await db.queryAs<{ outcome: string }>(
      person.userId,
      "select osirus.repeat_team_answer($1) as outcome",
      [answer],
    )
  )[0]!.outcome;

/** The worker that had it is gone without a word. */
const loseWorker = (answer: string) =>
  db.raw(
    "update osirus.team_answer_jobs set lease_until = now() - interval '1 second' where message_id = $1",
    [answer],
  );

const openJobs = async (person: TestIdentity) =>
  (
    await db.raw("select 1 from osirus.team_answer_jobs where asked_by = $1", [
      person.userId,
    ])
  ).length;

describe("asking the AI", () => {
  it("opens one empty answer in the thread, in the name of whoever asked", async () => {
    const { member, general } = await talkingTeam("Ask");

    const { question, answer } = await ask(member, general);

    expect(await storedMessage(db, answer)).toMatchObject({
      thread_id: question,
      author_kind: "ai",
      author_id: member.userId,
      answer_state: "working",
      body: "",
    });
    expect(await due()).toContain(member.userId);
  });

  it("answers in the same thread when the question stands in one", async () => {
    const { lead, member, general } = await talkingTeam("AskInside");
    const top = await say(db, lead, general, "Die Lieferung kommt Freitag.");

    const { question, answer } = await ask(member, general, "Reicht das?", top);

    expect((await storedMessage(db, question))!.thread_id).toBe(top);
    expect((await storedMessage(db, answer))!.thread_id).toBe(top);
  });
});

describe("working on a question", () => {
  it("gives it to one worker and puts the answer where it arrives", async () => {
    const { lead, member, teamId, general } = await talkingTeam("Work");
    const { question, answer } = await ask(member, general);

    const mine = await claim(member);
    expect(mine).toMatchObject({ outcome: "claimed", answer, attempt: 1 });
    const second = await claim(member);
    expect(second).toMatchObject({ outcome: "wait", answer: null });
    expect(second.seconds).toBeGreaterThan(60);
    // Somebody writes while the AI thinks.
    const between = await say(db, lead, general, "Ich schaue auch", {
      thread: question,
    });

    expect(await finish(answer, 1, "answer", "Drei Aufgaben.")).toBe("done");

    const stored = (await storedMessage(db, answer))!;
    expect(stored).toMatchObject({
      answer_state: "done",
      body: "Drei Aufgaben.",
    });
    expect(stored.position).toBeGreaterThan(
      (await storedMessage(db, between))!.position,
    );
    // The message above the thread changed with it, so every page hears of it.
    const { rev } = await clockOf(db, teamId);
    expect((await storedMessage(db, question))!.changed).toBe(rev);
    expect(await claim(member)).toMatchObject({ outcome: "none" });
    // The claim is over: nothing is written a second time.
    expect(await finish(answer, 1, "answer", "Noch einmal")).toBe("lost");
    expect((await storedMessage(db, answer))!.body).toBe("Drei Aufgaben.");
  });

  it("takes one question of a person after the other, oldest first, and does not hold up others", async () => {
    const { lead, member, general } = await talkingTeam("Queue");
    const first = await ask(member, general, "Eins?");
    const second = await ask(member, general, "Zwei?");
    const others = await ask(lead, general, "Drei?");

    expect((await claim(member)).answer).toBe(first.answer);
    expect((await claim(member)).outcome).toBe("wait");
    expect((await claim(lead)).answer).toBe(others.answer);
    await finish(first.answer, 1, "answer", "Ja");
    expect((await claim(member)).answer).toBe(second.answer);
  });

  it("tries again when a worker is lost, and gives up after the second", async () => {
    const { member, general } = await talkingTeam("Lost");
    const { answer } = await ask(member, general);

    await claim(member);
    expect(await due()).not.toContain(member.userId);
    await loseWorker(answer);
    expect(await due()).toContain(member.userId);
    expect(await claim(member)).toMatchObject({
      outcome: "claimed",
      attempt: 2,
    });
    // The first one comes back late and must not write over the second.
    expect(await finish(answer, 1, "answer", "Zu spät")).toBe("lost");
    await loseWorker(answer);

    expect(await claim(member)).toMatchObject({ outcome: "none" });
    expect(await storedMessage(db, answer)).toMatchObject({
      answer_state: "failed",
      body: "",
    });
    expect(await openJobs(member)).toBe(0);
  });

  it("waits before another attempt and tells how long", async () => {
    const { member, general } = await talkingTeam("Again");
    const { answer } = await ask(member, general);
    await claim(member);

    expect(await finish(answer, 1, "again", null, 30)).toBe("waiting");

    const next = await claim(member);
    expect(next.outcome).toBe("wait");
    expect(next.seconds).toBeGreaterThan(20);
    expect(next.seconds).toBeLessThanOrEqual(30);
    expect((await storedMessage(db, answer))!.answer_state).toBe("working");
  });

  it("says when the budget is used up or it did not work", async () => {
    const { member, general } = await talkingTeam("Ends");

    for (const result of ["refused", "failed"]) {
      const { question, answer } = await ask(member, general);
      await claim(member);

      expect(await finish(answer, 1, result)).toBe(result);

      const stored = (await storedMessage(db, answer))!;
      expect(stored).toMatchObject({ answer_state: result, body: "" });
      expect((await storedMessage(db, question))!.changed).toBe(stored.changed);
    }
    expect(await openJobs(member)).toBe(0);
  });

  it("gives up on everything open once the person has no seat any more", async () => {
    const { lead, member, general } = await talkingTeam("NoSeat");
    const { answer } = await ask(member, general);
    const [sub] = await db.raw<{ id: string }>(
      "select stripe_subscription_id as id from osirus.billing_subscriptions where user_id = $1",
      [lead.userId],
    );
    await storeSubscription(db, lead.userId, {
      id: sub!.id,
      status: "canceled",
    });

    expect((await claim(member)).outcome).toBe("none");

    expect((await storedMessage(db, answer))!.answer_state).toBe("failed");
  });

  it("takes an answer as long as the page allows", async () => {
    const { member, general } = await talkingTeam("LongAnswer");
    const { answer } = await ask(member, general);
    await claim(member);

    expect(
      await finish(answer, 1, "answer", "ä".repeat(CHANNEL_LIMITS.answer)),
    ).toBe("done");
  });

  it("knows nothing of a stranger or of a question that never was", async () => {
    const { stranger } = await talkingTeam("Unknown");

    expect((await claim(stranger)).outcome).toBe("none");
    expect(await finish(randomUUID(), 1, "answer", "x")).toBe("lost");
  });
});

describe("stopping", () => {
  it("is for whoever asked, and what the worker brings afterwards is dropped", async () => {
    const { lead, member, general } = await talkingTeam("Stop");
    const { question, answer } = await ask(member, general);
    await claim(member);

    expect(await stop(lead, answer)).toBe(false);
    expect((await storedMessage(db, answer))!.answer_state).toBe("working");
    expect(await stop(member, answer)).toBe(true);

    expect(await finish(answer, 1, "answer", "Trotzdem")).toBe("lost");
    const stored = (await storedMessage(db, answer))!;
    expect(stored).toMatchObject({ answer_state: "stopped", body: "" });
    expect((await storedMessage(db, question))!.changed).toBe(stored.changed);
    // Too late for one that is there: it stays as it is.
    const done = await ask(member, general);
    await claim(member);
    await finish(done.answer, 1, "answer", "Fertig");
    await stop(member, done.answer);
    expect(await storedMessage(db, done.answer)).toMatchObject({
      answer_state: "done",
      body: "Fertig",
    });
  });

  it("also happens when the question or the open answer is deleted", async () => {
    const { member, general } = await talkingTeam("Withdrawn");
    const remove = (id: string) =>
      db.queryAs(member.userId, "select osirus.delete_team_message($1)", [id]);
    const byQuestion = await ask(member, general);
    const byAnswer = await ask(member, general);

    await remove(byQuestion.question);
    await remove(byAnswer.answer);

    expect(await storedMessage(db, byQuestion.answer)).toMatchObject({
      answer_state: "stopped",
      deleted: false,
    });
    expect(await storedMessage(db, byAnswer.answer)).toMatchObject({
      answer_state: "stopped",
      deleted: true,
    });
    expect(await openJobs(member)).toBe(0);
  });
});

describe("asking once more", () => {
  it("opens the same answer again when it did not come", async () => {
    const { lead, member, general } = await talkingTeam("Repeat");
    const { answer } = await ask(member, general);
    await claim(member);
    await finish(answer, 1, "refused");

    expect(await repeat(lead, answer)).toBe("no_message");
    expect(await repeat(member, answer)).toBe("asked");
    // Twice in a row is still one question to answer.
    expect(await repeat(member, answer)).toBe("asked");

    expect(await openJobs(member)).toBe(1);
    expect(await claim(member)).toMatchObject({ outcome: "claimed", answer });
    await finish(answer, 1, "answer", "Jetzt aber");
    expect((await storedMessage(db, answer))!.body).toBe("Jetzt aber");
    expect(await repeat(member, answer)).toBe("no_message");
  });

  it("is over once the question is gone", async () => {
    const { member, general } = await talkingTeam("Gone");
    const { question, answer } = await ask(member, general);
    await db.queryAs(member.userId, "select osirus.delete_team_message($1)", [
      question,
    ]);

    expect(await repeat(member, answer)).toBe("no_message");
    expect(await openJobs(member)).toBe(0);
  });
});
