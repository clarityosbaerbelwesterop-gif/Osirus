import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase, type TestDatabase } from "./helpers/pglite";
import { addMember, invite, seedPerson, startTeam } from "./helpers/team-hub";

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
