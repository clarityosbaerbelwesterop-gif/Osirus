import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase, type TestDatabase } from "./helpers/pglite";
import {
  addMember,
  fullTeam,
  invite,
  seedPerson,
  startTeam,
} from "./helpers/team-hub";

// What the team hub means for a person's data: the copy they can download,
// deleting an account that leads a team, and how long invitations are kept.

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

const { deleteAccount, exportAccountData } =
  await import("../src/lib/privacy/account");
const { applyRetention } = await import("../src/lib/privacy/retention");
const { goAway } = await import("../src/lib/teams/absence");
const { commentTask, createTask } = await import("../src/lib/teams/tasks");
const { dayAfter, today } = await import("../src/lib/teams/words");

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});

describe("the copy of a person's data", () => {
  it("has their team, membership and invitations, not their colleagues", async () => {
    const lead = await seedPerson(db, "LeaExport");
    const mia = await seedPerson(db, "MiaExport");
    const teamId = await startTeam(db, lead, { name: "Nordlicht", seats: 4 });
    await addMember(db, lead, teamId, mia);
    const { codeHash } = await invite(db, lead, teamId, {
      email: "neu@firma.example",
    });

    const [ofLead, ofMia] = [
      await exportAccountData(lead as never),
      await exportAccountData(mia as never),
    ];

    expect(ofMia).not.toHaveProperty("notAvailable");
    expect(ofMia.data.team).toEqual([
      expect.objectContaining({ id: teamId, name: "Nordlicht" }),
    ]);
    expect(ofMia.data.teamMembership).toEqual([
      expect.objectContaining({ user_id: mia.userId, role: "member" }),
    ]);
    expect(ofMia.data.teamInvitations).toEqual([]);
    expect(JSON.stringify(ofMia.data)).not.toContain("LeaExport");
    expect(ofLead.data.teamInvitations).toContainEqual(
      expect.objectContaining({ email: "neu@firma.example" }),
    );
    // The fingerprint opens nothing, but it is no one's data either.
    expect(JSON.stringify(ofLead.data)).not.toContain(codeHash);
  });
});

describe("the tasks in the copy of a person's data", () => {
  it("are their own, with what they wrote and when they were away", async () => {
    const { lead, member, teamId } = await fullTeam(db, "Tasks");
    const task = async (title: string, by: string, assigneeId: string) => {
      const created = await createTask(by, teamId, {
        title,
        detail: "",
        priority: "normal",
        dueOn: null,
        assigneeId,
      });
      if ("refused" in created) throw new Error(created.refused);
      return created.id;
    };
    const given = await task("Angebot", lead.userId, member.userId);
    await task("Geheime Liste der Leitung", lead.userId, lead.userId);
    await commentTask(member.userId, teamId, given, "Mache ich morgen.");
    await commentTask(lead.userId, teamId, given, "Nur von der Leitung.");
    await goAway(member.userId, {
      until: dayAfter(today(), 3),
      cover: "none",
      colleagueId: null,
    });

    const { data } = await exportAccountData(member as never);

    expect(data.teamTasksCreated).toEqual([]);
    expect(data.teamTasksAssigned).toEqual([
      expect.objectContaining({ id: given, title: "Angebot" }),
    ]);
    expect(data.teamTaskEntries).toEqual([
      expect.objectContaining({ kind: "comment", body: "Mache ich morgen." }),
    ]);
    expect(data.teamAbsences).toEqual([
      expect.objectContaining({ user_id: member.userId, cover: "none" }),
    ]);
    expect(JSON.stringify(data)).not.toMatch(
      /Geheime Liste|Nur von der Leitung/,
    );
  });
});

describe("deleting the account of a team's lead", () => {
  it("waits until the others are removed, and ends no subscription before", async () => {
    const lead = await seedPerson(db, "LeaDelete");
    const mia = await seedPerson(db, "MiaDelete");
    const teamId = await startTeam(db, lead, { name: "Nordlicht", seats: 3 });
    await addMember(db, lead, teamId, mia);
    const cancelSubscription = vi.fn(async () => {});
    const attempt = () =>
      deleteAccount(
        lead as never,
        { endSubscription: true },
        { cancelSubscription },
      );

    await expect(attempt()).rejects.toMatchObject({
      code: "team_has_members",
      message: expect.stringMatching(
        /^Du leitest das Team „Nordlicht“ mit einem weiteren Mitglied\./,
      ),
    });
    expect(cancelSubscription).not.toHaveBeenCalled();
    expect(
      await db.raw("select 1 from osirus.teams where id = $1", [teamId]),
    ).toHaveLength(1);

    await db.queryAs(
      lead.userId,
      "delete from osirus.team_members where user_id = $1",
      [mia.userId],
    );
    await attempt().catch((error: Error) => {
      // The sign-in itself lives in the auth schema, which this database
      // does not have; everything before it must have gone through.
      expect(error.message).toMatch(/neon_auth|delete_own_auth_user|auth/i);
    });
    expect(cancelSubscription).toHaveBeenCalledTimes(1);
  });
});

describe("invitations", () => {
  it("are deleted a month after they were used or ran out", async () => {
    const lead = await seedPerson(db, "LeaKeep");
    const teamId = await startTeam(db, lead, { seats: 9 });
    const made = {
      open: await invite(db, lead, teamId),
      justExpired: await invite(db, lead, teamId),
      longExpired: await invite(db, lead, teamId),
      longUsed: await invite(db, lead, teamId),
    };
    const age = (id: string, set: string) =>
      db.raw(`update osirus.team_invitations set ${set} where id = $1`, [id]);
    await age(
      made.justExpired.id,
      "created_at = now() - interval '36 days', expires_at = now() - interval '29 days'",
    );
    await age(
      made.longExpired.id,
      "created_at = now() - interval '38 days', expires_at = now() - interval '31 days'",
    );
    await age(
      made.longUsed.id,
      "created_at = now() - interval '33 days', accepted_at = now() - interval '31 days'",
    );

    const result = await applyRetention();

    expect(result.teamInvitations).toBe(2);
    const kept = await db.raw<{ id: string }>(
      "select id from osirus.team_invitations where team_id = $1",
      [teamId],
    );
    expect(kept.map((row) => row.id).sort()).toEqual(
      [made.open.id, made.justExpired.id].sort(),
    );
  });
});

describe("absences", () => {
  it("are forgotten three months after they are over, the tasks stay", async () => {
    const { member, teamId } = await fullTeam(db, "Forget");
    const days = (n: number) => dayAfter(today(), -n);
    const absence = (until: string, ended: string | null) =>
      db.raw(
        `insert into osirus.team_absences
           (team_id, user_id, until, cover, started_at, ended_at)
         values ($1, $2, $3::date, 'none', now() - interval '200 days',
                 $4::timestamptz)`,
        [teamId, member.userId, until, ended],
      );
    // Long over, by its last day; and back early, also long ago.
    await absence(days(95), days(94));
    await absence(days(60), days(120));
    // Over for some weeks; and one that ran out without coming back.
    await absence(days(80), days(80));
    await absence(days(40), null);

    const result = await applyRetention();

    expect(result.teamAbsences).toBe(2);
    const kept = await db.raw<{ until: string }>(
      `select until::text as until from osirus.team_absences
        where user_id = $1 order by until`,
      [member.userId],
    );
    expect(kept.map((row) => row.until)).toEqual([days(80), days(40)]);
  });
});
