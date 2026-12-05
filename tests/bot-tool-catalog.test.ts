import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { toolsForPlanning, PLAN_TOOL_LIMIT } =
  await import("../src/lib/agents/bot-tool-call");

const tool = (id: string, title: string, summary = "") => ({
  id,
  title,
  summary,
});

describe("tools the planner sees", () => {
  it("shows every tool when they fit", () => {
    const catalog = [tool("a", "Kalender"), tool("b", "Notizen")];
    expect(toolsForPlanning("hallo", catalog)).toBe(catalog);
  });

  it("keeps tools beyond the first 40 reachable when the message is about them", () => {
    const catalog = Array.from({ length: 60 }, (_, index) =>
      tool(`mcp.s.t${index}`, `Werkzeug ${index}`, "allgemeine Daten"),
    );
    catalog.push(
      tool(
        "github.pull_request",
        "Pull Request öffnen",
        "Opens a pull request",
      ),
    );
    const shown = toolsForPlanning(
      "Öffne einen Pull Request im Osirus Repository",
      catalog,
    );
    expect(shown).toHaveLength(PLAN_TOOL_LIMIT);
    expect(shown.map((entry) => entry.id)).toContain("github.pull_request");
  });

  it("puts a tool named by its id first and keeps catalog order otherwise", () => {
    const catalog = Array.from({ length: 50 }, (_, index) =>
      tool(`mcp.s.t${index}`, `Werkzeug ${index}`),
    );
    const shown = toolsForPlanning("nutze mcp.s.t49 bitte", catalog, 3);
    expect(shown.map((entry) => entry.id)).toEqual([
      "mcp.s.t0",
      "mcp.s.t1",
      "mcp.s.t49",
    ]);
  });
});
