import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

// The bot path works on the person's repositories over a feature branch and
// a pull request, never by writing the default branch directly: the schema
// demands a branch, and a run naming the default branch is refused.

vi.mock("server-only", () => ({}));
vi.mock("../src/lib/connectors/github", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/connectors/github")>()),
  githubCredential: vi.fn(async (_identity: unknown, scope: string) =>
    scope === "repo:read" || scope === "repo:write" ? "token" : null,
  ),
}));

const { githubToolsForWorkspace } =
  await import("../src/lib/connectors/github-tools");

const identity = { userId: "u", organizationId: "o", workspaceId: "w" };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
const realFetch = globalThis.fetch;

afterAll(() => {
  globalThis.fetch = realFetch;
});
afterEach(() => {
  fetchCalls.length = 0;
  globalThis.fetch = realFetch;
});

function mockGithubFetch() {
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const target = String(url);
    fetchCalls.push({ url: target, init });
    if (target === "https://api.github.com/repos/o/r") {
      return json({
        name: "r",
        owner: { login: "o" },
        private: true,
        default_branch: "main",
        size: 12,
        pushed_at: "2026-12-01T00:00:00Z",
      });
    }
    if (target.endsWith("/git/ref/heads/main"))
      return json({ object: { sha: "abc123" } });
    if (target.includes("/git/ref/heads/"))
      return json({ message: "Not Found" }, 404);
    if (target.endsWith("/contents/README.md"))
      return json({
        path: "README.md",
        content: Buffer.from("hello").toString("base64"),
        commit: { sha: "def456" },
        content2: undefined,
      });
    return json({});
  }) as typeof fetch;
}

describe("github.file.write works on a branch only", () => {
  it("demands a branch in its input", async () => {
    const tools = await githubToolsForWorkspace(identity as never);
    const tool = tools.find((entry) => entry.id === "github.file.write")!;
    const withoutBranch = tool.inputSchema.safeParse({
      repository: "o/r",
      path: "README.md",
      content: "hello",
      message: "Update",
    });
    expect(withoutBranch.success).toBe(false);
  });

  it("refuses a write that targets the default branch", async () => {
    mockGithubFetch();
    const tools = await githubToolsForWorkspace(identity as never);
    const tool = tools.find((entry) => entry.id === "github.file.write")!;
    await expect(
      tool.run(
        {
          repository: "o/r",
          path: "README.md",
          content: "hello",
          message: "Update",
          branch: "main",
        } as never,
        {
          runId: "r",
          stageId: "s",
          armId: "general",
          organizationId: "o",
          workspaceId: "w",
        } as never,
      ),
    ).rejects.toThrow(/github_default_branch_write_refused/);
  });

  it("writes to a feature branch and reports the commit", async () => {
    mockGithubFetch();
    const tools = await githubToolsForWorkspace(identity as never);
    const tool = tools.find((entry) => entry.id === "github.file.write")!;
    const result = (await tool.run(
      {
        repository: "o/r",
        path: "README.md",
        content: "hello",
        message: "Update",
        branch: "feature/summary",
      } as never,
      {
        runId: "r",
        stageId: "s",
        armId: "general",
        organizationId: "o",
        workspaceId: "w",
      } as never,
    )) as { branch: string; createdBranch: boolean; commit: string | null };
    expect(result.branch).toBe("feature/summary");
    expect(result.createdBranch).toBe(true);
    expect(result.commit).toBe("def456");
    expect(
      fetchCalls.some(
        (entry) =>
          entry.init?.method === "POST" && entry.url.endsWith("/git/refs"),
      ),
    ).toBe(true);
  });
});
