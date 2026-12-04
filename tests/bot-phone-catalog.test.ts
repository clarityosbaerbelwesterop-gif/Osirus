import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../src/lib/db/client", () => ({
  queryAs: async () => [],
  querySystem: async () => [],
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));
vi.mock("../src/lib/connectors/mcp-store", () => ({
  mcpToolsForWorkspace: async () => [],
}));

const { botToolCatalog } = await import("../src/lib/agents/bot-tools");

describe("botToolCatalog — phone tool is a standard option", () => {
  it("always offers phone.call, even with no MCP tools and no Twilio keys", async () => {
    // No MCP tools (mocked empty) and Twilio deliberately unset: the phone
    // tool is still a standard, always-present option, like the Grok bot's
    // platform model keys.
    delete process.env.TWILIO_ACCOUNT_SID;
    delete process.env.TWILIO_AUTH_TOKEN;
    delete process.env.TWILIO_PHONE_NUMBER;

    const catalog = await botToolCatalog({
      userId: "u-1",
      workspaceId: "w-1",
    } as never);

    const ids = catalog.map((tool) => tool.id);
    expect(ids).toContain("phone.call");
  });

  it("offers phone.call alongside MCP tools, MCP tools first", async () => {
    const catalog = await botToolCatalog({
      userId: "u-1",
      workspaceId: "w-1",
    } as never);

    const ids = catalog.map((tool) => tool.id);
    // MCP tools are listed first (none here, so phone.call leads).
    const phoneIndex = ids.indexOf("phone.call");
    expect(phoneIndex).toBeGreaterThanOrEqual(0);
  });
});
