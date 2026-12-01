import { describe, expect, it } from "vitest";
import {
  handleMcpMessage,
  invalidArguments,
  MCP_PROTOCOL_VERSIONS,
  negotiateVersion,
  RPC,
  unsupportedVersionHeader,
  type McpTool,
} from "../src/lib/mcp-server/protocol";

// Osirus as an MCP server (customer review 2026-12-01): the JSON-RPC side.

const echo: McpTool = {
  name: "echo",
  title: "Echo",
  description: "Gibt den Text zurück.",
  inputSchema: {
    type: "object",
    properties: {
      text: {
        type: "string",
        description: "Text",
        minLength: 1,
        maxLength: 10,
      },
      loud: { type: "boolean", description: "Laut" },
    },
    required: ["text"],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  run: async (args) => ({
    text: args.loud ? String(args.text).toUpperCase() : String(args.text),
  }),
};

const broken: McpTool = {
  ...echo,
  name: "broken",
  run: async () => {
    throw new Error("database password leaked in this message");
  },
};

const call = (message: unknown) => handleMcpMessage(message, [echo, broken]);

describe("MCP lifecycle", () => {
  it("initializes with the client's version, or the newest it speaks", async () => {
    const answer = await call({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {} },
    });
    expect(answer).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "osirus" },
      },
    });
    expect(negotiateVersion("1999-01-01")).toBe(MCP_PROTOCOL_VERSIONS[0]);
    expect(negotiateVersion(undefined)).toBe(MCP_PROTOCOL_VERSIONS[0]);
  });

  it("answers ping and never answers a notification", async () => {
    expect(await call({ jsonrpc: "2.0", id: "p", method: "ping" })).toEqual({
      jsonrpc: "2.0",
      id: "p",
      result: {},
    });
    expect(
      await call({ jsonrpc: "2.0", method: "notifications/initialized" }),
    ).toBeNull();
  });

  it("refuses what is not JSON-RPC 2.0 and methods it does not know", async () => {
    expect(await call([1, 2])).toMatchObject({
      error: { code: RPC.invalidRequest },
    });
    expect(await call({ id: 3, method: "ping" })).toMatchObject({
      id: 3,
      error: { code: RPC.invalidRequest },
    });
    expect(
      await call({ jsonrpc: "2.0", id: 4, method: "resources/list" }),
    ).toMatchObject({ id: 4, error: { code: RPC.methodNotFound } });
  });

  it("knows which version headers it speaks", () => {
    expect(unsupportedVersionHeader(null)).toBe(false);
    expect(unsupportedVersionHeader("2025-06-18")).toBe(false);
    expect(unsupportedVersionHeader("2030-01-01")).toBe(true);
  });
});

describe("MCP tools", () => {
  it("lists the tools with schema and annotations, without their code", async () => {
    const answer = (await call({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/list",
    })) as { result: { tools: Array<Record<string, unknown>> } };
    expect(answer.result.tools.map((tool) => tool.name)).toEqual([
      "echo",
      "broken",
    ]);
    expect(answer.result.tools[0]).toMatchObject({
      title: "Echo",
      inputSchema: { type: "object", required: ["text"] },
      annotations: { readOnlyHint: true },
    });
    expect(answer.result.tools[0]).not.toHaveProperty("run");
  });

  it("calls a tool and returns its text", async () => {
    expect(
      await call({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "echo", arguments: { text: "hallo", loud: true } },
      }),
    ).toEqual({
      jsonrpc: "2.0",
      id: 6,
      result: { content: [{ type: "text", text: "HALLO" }], isError: false },
    });
  });

  it("checks arguments against the tool's schema", async () => {
    for (const args of [
      {},
      { text: "" },
      { text: 5 },
      { text: "viel zu lang hier" },
      { text: "ok", loud: "ja" },
      { text: "ok", extra: 1 },
    ])
      expect(
        await call({
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: { name: "echo", arguments: args },
        }),
        JSON.stringify(args),
      ).toMatchObject({ error: { code: RPC.invalidParams } });
    expect(invalidArguments(echo, { text: "ok" })).toBeNull();
  });

  it("refuses an unknown tool", async () => {
    expect(
      await call({
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: { name: "rm_rf", arguments: {} },
      }),
    ).toMatchObject({ id: 8, error: { code: RPC.invalidParams } });
  });

  it("reports a failing tool without its internals", async () => {
    const answer = (await call({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "broken", arguments: { text: "x" } },
    })) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(answer.result.isError).toBe(true);
    expect(JSON.stringify(answer)).not.toMatch(/password/);
  });
});
