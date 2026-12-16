import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A command in a Code workspace answers by its deadline even when the
// sandbox never reports back. On 2026-12-16 a clone's git-lfs child kept the
// command's output open after its limit; the call never returned and Vercel
// cut the whole request at 300 s, twice for the same run.

const state = vi.hoisted(() => ({
  hang: true,
  calls: [] as Array<Record<string, unknown>>,
}));
vi.mock("@vercel/sandbox", () => ({
  Sandbox: {
    get: vi.fn(async () => ({
      persistent: true,
      status: "running",
      runCommand: (params: Record<string, unknown>) => {
        state.calls.push(params);
        if (state.hang) return new Promise(() => undefined);
        return Promise.resolve({
          exitCode: 0,
          durationMs: 5,
          stdout: async () => "ok\n",
          stderr: async () => "",
        });
      },
    })),
  },
}));

const { reattachVercelSandbox } = await import("../src/lib/sandbox/vercel");

beforeEach(() => {
  vi.useFakeTimers();
  state.hang = true;
  state.calls.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a command the sandbox never reports back on", () => {
  it("ends as not completed shortly after its limit", async () => {
    // Arrange
    const handle = await reattachVercelSandbox("osirus-run-1");
    if (!handle) throw new Error("no handle");

    // Act
    const pending = handle.runCommand({
      cmd: "git",
      args: ["clone", "--", "https://github.com/osirus/game.git", "repo"],
      timeoutMs: 180_000,
    });
    await vi.advanceTimersByTimeAsync(190_000);
    const result = await pending;

    // Assert
    expect(result.exitCode).toBeNull();
    expect(result.stderr).toMatch(/timed out/);
    expect(state.calls[0]).toMatchObject({ timeoutMs: 180_000 });
  });

  it("still returns a command that finishes in time as it finished", async () => {
    // Arrange
    state.hang = false;
    const handle = await reattachVercelSandbox("osirus-run-2");
    if (!handle) throw new Error("no handle");

    // Act
    const result = await handle.runCommand({ cmd: "true", timeoutMs: 1_000 });

    // Assert
    expect(result).toMatchObject({ exitCode: 0, stdout: "ok\n" });
  });
});
