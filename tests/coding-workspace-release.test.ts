import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";

// Production 2026-12-07 17:55: every Code run failed at "Open the coding
// workspace" with Vercel Sandbox HTTP 402, "Hobby plan usage limit exceeded
// for Snapshots Storage". A Code workspace is a persistent sandbox, so a run
// can span many background slices; Vercel keeps its filesystem as an
// ~850 MB snapshot whenever it stops or times out, for seven days. Nothing
// deleted a workspace once its run was over: 19 snapshots of finished runs
// (16 GB) held the storage, 12 of them from accounts already deleted.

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

const { releaseSettledWorkspaces, userWorkspaces, removeWorkspaces } =
  await import("../src/lib/coding/release");

let db: TestDatabase;
let tenant: TestIdentity;
beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
  tenant = await db.seedTenant("release");
}, 120_000);
afterAll(async () => {
  await db?.close();
});

async function runWithWorkspace(runStatus: string, workspaceStatus: string) {
  const { runId } = await db.seedRun(tenant);
  await db.raw(`update osirus.runs set status = $2 where id = $1::uuid`, [
    runId,
    runStatus,
  ]);
  const handle = `osirus-${runId}`;
  await db.raw(
    `insert into osirus.coding_workspaces (run_id, driver, handle, status)
     values ($1::uuid, 'vercel', $2, $3)`,
    [runId, handle, workspaceStatus],
  );
  return { runId, handle };
}

async function statusOf(handle: string) {
  const [row] = await db.raw<{ status: string }>(
    `select status from osirus.coding_workspaces where handle = $1`,
    [handle],
  );
  return row?.status;
}

function provider(answer: (name: string) => boolean = () => true) {
  const removed: string[] = [];
  return {
    removed,
    driver: {
      id: "vercel",
      availability: () => ({
        configured: true as const,
        driver: "vercel",
        reason: "",
      }),
      create: async () => {
        throw new Error("not used");
      },
      remove: async (name: string) => {
        removed.push(name);
        return answer(name);
      },
    },
  };
}

describe("the workspace of a run that is over", () => {
  it("is deleted at the provider, snapshots included, and recorded as destroyed", async () => {
    // Arrange: finished, failed and cancelled runs keep a stopped workspace;
    // one run is still working in its own.
    const done = await runWithWorkspace("completed", "stopped");
    const failed = await runWithWorkspace("failed", "stopped");
    const cancelled = await runWithWorkspace("cancelled", "ready");
    const working = await runWithWorkspace("running", "ready");
    const { driver, removed } = provider();

    // Act
    const released = await releaseSettledWorkspaces({ driver, limit: 10 });

    // Assert
    expect(released.sort()).toEqual(
      [done.handle, failed.handle, cancelled.handle].sort(),
    );
    expect(removed).not.toContain(working.handle);
    expect(await statusOf(done.handle)).toBe("destroyed");
    expect(await statusOf(cancelled.handle)).toBe("destroyed");
    expect(await statusOf(working.handle)).toBe("ready");
  });

  it("is asked for once: a released workspace is not deleted again", async () => {
    // Arrange
    const done = await runWithWorkspace("completed", "stopped");
    await releaseSettledWorkspaces({ driver: provider().driver, limit: 50 });
    const { driver, removed } = provider();

    // Act
    await releaseSettledWorkspaces({ driver, limit: 50 });

    // Assert
    expect(removed).not.toContain(done.handle);
  });

  it("stays on the list when the provider could not delete it, for the next sweep", async () => {
    // Arrange
    const done = await runWithWorkspace("completed", "stopped");
    const { driver } = provider(() => false);

    // Act
    const released = await releaseSettledWorkspaces({
      driver,
      runId: done.runId,
    });

    // Assert
    expect(released).toEqual([]);
    expect(await statusOf(done.handle)).toBe("stopped");
  });

  it("is released newest first by the sweep: only a recent one still holds a snapshot", async () => {
    // Arrange: nothing else left over; a workspace from ten days ago (its
    // snapshot expired at Vercel after seven) and one from today.
    await releaseSettledWorkspaces({ driver: provider().driver, limit: 500 });
    const old = await runWithWorkspace("failed", "ready");
    await db.raw(
      `update osirus.coding_workspaces
          set created_at = now() - interval '10 days'
        where handle = $1`,
      [old.handle],
    );
    const recent = await runWithWorkspace("cancelled", "ready");
    const { driver, removed } = provider();

    // Act: a sweep with room for one
    await releaseSettledWorkspaces({ driver, limit: 1 });

    // Assert
    expect(removed).toEqual([recent.handle]);
    expect(await statusOf(old.handle)).toBe("ready");
  });

  it("is the only one released when the run that just settled is named", async () => {
    // Arrange
    const named = await runWithWorkspace("completed", "stopped");
    const other = await runWithWorkspace("completed", "stopped");
    const { driver, removed } = provider();

    // Act
    await releaseSettledWorkspaces({ driver, runId: named.runId });

    // Assert
    expect(removed).toEqual([named.handle]);
    expect(await statusOf(other.handle)).toBe("stopped");
  });
});

describe("the workspaces of an account being deleted", () => {
  it("are listed while the rows exist and deleted at the provider, the running one too", async () => {
    // Arrange
    const person = await db.seedTenant("leaving");
    const { runId } = await db.seedRun(person);
    await db.raw(
      `insert into osirus.coding_workspaces (run_id, driver, handle, status)
       values ($1::uuid, 'vercel', $2, 'ready')`,
      [runId, `osirus-${runId}`],
    );
    const { driver, removed } = provider();

    // Act
    const listed = await userWorkspaces(person.userId);
    await db.raw(`delete from osirus.organizations where id = $1::uuid`, [
      person.organizationId,
    ]);
    const gone = await removeWorkspaces(listed, driver);

    // Assert
    expect(gone).toEqual([`osirus-${runId}`]);
    expect(removed).toEqual([`osirus-${runId}`]);
  });
});
