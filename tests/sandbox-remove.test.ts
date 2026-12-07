import { beforeEach, describe, expect, it, vi } from "vitest";

// A Code workspace whose run is over is deleted by its name, with its
// snapshots (coding/release.ts). Getting it must not start its VM again.

const state = vi.hoisted(() => ({
  gets: [] as Array<Record<string, unknown>>,
  deletes: [] as Array<Record<string, unknown> | undefined>,
  missing: false,
  failing: false,
}));
vi.mock("@vercel/sandbox", () => ({
  Sandbox: {
    get: vi.fn(async (params: Record<string, unknown>) => {
      state.gets.push(params);
      if (state.failing) throw new Error("fetch failed");
      if (state.missing)
        throw Object.assign(new Error("Status code 404 is not ok"), {
          response: { status: 404 },
        });
      return {
        name: params.name,
        delete: async (options?: Record<string, unknown>) => {
          state.deletes.push(options);
        },
      };
    }),
  },
}));

const { VercelSandboxDriver } = await import("../src/lib/sandbox/vercel");

beforeEach(() => {
  state.gets.length = 0;
  state.deletes.length = 0;
  state.missing = false;
  state.failing = false;
});

describe("removing a workspace by its name", () => {
  it("deletes it with its snapshots without resuming it", async () => {
    // Act
    const gone = await new VercelSandboxDriver().remove("osirus-run-1");

    // Assert
    expect(gone).toBe(true);
    expect(state.gets[0]).toMatchObject({
      name: "osirus-run-1",
      resume: false,
    });
    expect(state.deletes).toEqual([{ deleteOrphanSnapshots: true }]);
  });

  it("counts one that no longer exists as gone", async () => {
    // Arrange
    state.missing = true;

    // Act
    const gone = await new VercelSandboxDriver().remove("osirus-run-2");

    // Assert
    expect(gone).toBe(true);
    expect(state.deletes).toEqual([]);
  });

  it("reports an unknown outcome when the provider cannot be asked", async () => {
    // Arrange
    state.failing = true;

    // Act
    const gone = await new VercelSandboxDriver().remove("osirus-run-3");

    // Assert
    expect(gone).toBe(false);
  });
});
