import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { seedCloudAgent } from "./helpers/cloud-agents";
import { createTestDatabase, type TestDatabase } from "./helpers/pglite";

// The data export (Art. 15/20) against every migration: each table it names
// exists and is readable as the person, the work of a run is in it, and no
// sealed secret or share token leaves the database.

const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));

vi.mock("server-only", () => ({}));
vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));
vi.mock("../src/lib/billing/store", () => ({
  currentSubscription: async () => null,
}));

const { exportAccountData } = await import("../src/lib/privacy/account");

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});

describe("data export against the real schema", () => {
  it("reads every table, includes the run's steps and withholds secrets", async () => {
    const person = await db.seedTenant("export");
    const other = await db.seedTenant("other");
    const { runId, stageId } = await db.seedRun(person);
    await db.raw(
      `update osirus.run_stages set output = '{"answer":"Ergebnis A"}' where id = $1`,
      [stageId],
    );
    await db.raw(
      `insert into osirus.run_events (run_id, stage_id, sequence, type, visibility, summary)
       values ($1, $2, 1, 'agent.step', 'user', 'Sichtbarer Schritt'),
              ($1, $2, 2, 'slice.yielded', 'internal', 'Intern')`,
      [runId, stageId],
    );
    // Another tenant's run must never appear.
    const foreign = await db.seedRun(other);
    await db.raw(
      `update osirus.run_stages set output = '{"answer":"Fremd"}' where id = $1`,
      [foreign.stageId],
    );
    await db
      .raw(
        `insert into osirus.webhook_endpoints
         (organization_id, workspace_id, created_by, name, source, secret_sealed, events)
       values ($1, $2, $3, 'Hook', 'github', 'v1:sealed-secret', '{}'::text[])`,
        [person.organizationId, person.workspaceId, person.userId],
      )
      .catch(async () => {
        // Column shapes differ between migrations; insert the minimum.
        await db.raw(
          `insert into osirus.webhook_endpoints
           (organization_id, workspace_id, created_by, name, source, secret_sealed)
         values ($1, $2, $3, 'Hook', 'github', 'v1:sealed-secret')`,
          [person.organizationId, person.workspaceId, person.userId],
        );
      });

    // What a bot remembers: the person's own, not a colleague's.
    for (const [who, fact] of [
      [person, "Mag Tee."],
      [other, "Mag Fremdes."],
    ] as const) {
      const [bot] = await db.raw<{ id: string }>(
        `insert into osirus.agents
           (organization_id, workspace_id, name, system_prompt, model_id, created_by)
         values ($1, $2, 'Ada', 'Du hilfst.', 'auto', $3) returning id`,
        [who.organizationId, who.workspaceId, who.userId],
      );
      const key = [who.workspaceId, who.userId, bot!.id];
      await db.raw(
        `insert into osirus.bot_memories (workspace_id, user_id, agent_id, fact)
         values ($1, $2, $3, $4)`,
        [...key, fact],
      );
      await db.raw(
        `insert into osirus.bot_memory_off (workspace_id, user_id, agent_id)
         values ($1, $2, $3)`,
        key,
      );
    }

    // A cloud agent: the goal, the files by name. Not a colleague's.
    const mine = await seedCloudAgent(db, person, { runStatus: "completed" });
    await seedCloudAgent(db, other, { goal: "Fremdes Ziel" });
    await db.raw(
      `insert into osirus.cloud_agent_files
         (organization_id, workspace_id, user_id, cloud_agent_id, run_id, role,
          path, media_type, bytes, content_base64)
       values ($1, $2, $3, $4, $5, 'file', 'preise.csv', 'text/csv', 6,
               'SW5oYWx0')`,
      [
        person.organizationId,
        person.workspaceId,
        person.userId,
        mine.id,
        mine.runId,
      ],
    );

    const result = await exportAccountData(person as never);
    expect(result).not.toHaveProperty("notAvailable");
    const text = JSON.stringify(result.data);
    expect(text).toContain("Ergebnis A");
    expect(text).toContain("Sichtbarer Schritt");
    expect(text).not.toContain("Intern");
    expect(text).not.toContain("Fremd");
    expect(text).not.toContain("sealed-secret");
    expect(result.data.botMemories).toEqual([
      expect.objectContaining({ fact: "Mag Tee." }),
    ]);
    expect(result.data.botMemoryOff).toHaveLength(1);
    expect(result.data.cloudAgents).toEqual([
      expect.objectContaining({
        goal: "Vergleiche die Preise dreier Anbieter.",
      }),
    ]);
    // Up to 100 MB of files: named here, downloaded from the agent's page.
    expect(result.data.cloudAgentFiles).toEqual([
      expect.objectContaining({ path: "preise.csv", bytes: 6 }),
    ]);
    expect(text).not.toContain("SW5oYWx0");
    expect(result.data.webhooks).toHaveLength(1);
    expect(result.data.workspaceMemberships).toHaveLength(1);
  });
});
