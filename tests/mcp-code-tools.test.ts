import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { githubRepositoryUrl, matchModelName } =
  await import("../src/lib/mcp-server/code-tools");

describe("Code over MCP", () => {
  it("reads a repository as owner/name or GitHub URL", () => {
    expect(githubRepositoryUrl("clarityosbaerbelwesterop-gif/Osirus")).toBe(
      "https://github.com/clarityosbaerbelwesterop-gif/Osirus",
    );
    expect(githubRepositoryUrl("https://github.com/acme/app.git")).toBe(
      "https://github.com/acme/app",
    );
    expect(githubRepositoryUrl("https://gitlab.com/acme/app")).toBeNull();
    expect(githubRepositoryUrl("not a repo")).toBeNull();
  });

  it("finds the model a person names, by its name or reference", () => {
    const models = [
      { name: "Kimi K3.1 Pro", ref: "nvidia:moonshotai/kimi-k3.1-pro" },
      { name: "Qwen3.8 Max", ref: "unorouter:qwen3.8-max:free" },
    ];
    expect(matchModelName(models, "Kimi K3.1 Pro")?.ref).toBe(
      "nvidia:moonshotai/kimi-k3.1-pro",
    );
    expect(matchModelName(models, "kimi pro")?.ref).toBe(
      "nvidia:moonshotai/kimi-k3.1-pro",
    );
    expect(matchModelName(models, "qwen3.8-max")?.name).toBe("Qwen3.8 Max");
    expect(matchModelName(models, "gpt-9")).toBeNull();
  });
});
