import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { McpAccess } from "../src/components/settings/mcp-access";

// Settings → KI-Tools (MCP): the lines that connect Claude Code and Cursor.

describe("MCP access settings", () => {
  it("shows the Claude Code and Cursor lines for the endpoint, and no token before one is made", () => {
    const html = renderToStaticMarkup(
      createElement(McpAccess, {
        tokens: [],
        endpoint: "https://osirus-ai.com/api/mcp-server",
      }),
    );
    expect(html).toContain(
      "claude mcp add --transport http osirus https://osirus-ai.com/api/mcp-server --header &quot;Authorization: Bearer osk_…&quot;",
    );
    expect(html).toContain("~/.cursor/mcp.json");
    expect(html).toContain(
      "&quot;url&quot;: &quot;https://osirus-ai.com/api/mcp-server&quot;",
    );
    expect(html).toContain("Noch kein Zugang erstellt.");
    expect(html).not.toMatch(/osk_[A-Za-z0-9_-]{43}/);
  });

  it("lists active tokens by name and first characters only", () => {
    const html = renderToStaticMarkup(
      createElement(McpAccess, {
        tokens: [
          {
            id: "6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d",
            name: "Cursor Laptop",
            prefix: "osk_AbCd",
            createdAt: "2026-12-01T10:00:00.000Z",
            lastUsedAt: null,
            expiresAt: null,
          },
        ],
        endpoint: "https://osirus-ai.com/api/mcp-server",
      }),
    );
    expect(html).toContain("Cursor Laptop");
    expect(html).toContain("osk_AbCd…");
    expect(html).toContain("noch nie genutzt");
    expect(html).toContain('aria-label="Cursor Laptop widerrufen"');
  });
});
