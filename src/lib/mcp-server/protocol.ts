// Osirus as an MCP server: the JSON-RPC side of the Streamable HTTP
// transport, without state (no session id, no server-sent events). Pure:
// the tools come in from the route, so this file is tested on its own.
// https://modelcontextprotocol.io/specification (2025-06-18 and earlier).

export const MCP_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

export const SERVER_INFO = {
  name: "osirus",
  title: "Osirus",
  version: "1.0.0",
};

const INSTRUCTIONS =
  "Osirus ist ein KI-Team mit Freigabeknopf: Agents beantwortet Fragen, Bots sind Spezialisten mit eigener Rolle, Code arbeitet Aufgaben in GitHub-Repositories ab. Alles über diese Werkzeuge zählt gegen das Osirus-Kontingent der Person. Freigaben entscheidet die Person in Osirus selbst; dieser Server kann sie nur anzeigen. Eine autonome Code-Aufgabe braucht keine Freigabe: sie arbeitet in ihrer Sandbox und liefert einen Pull Request auf einem neuen Branch, nie direkt auf main.";

type JsonSchemaProperty = {
  type: "string" | "boolean";
  description: string;
  maxLength?: number;
  minLength?: number;
  enum?: readonly string[];
};

export type McpTool = {
  name: string;
  title: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, JsonSchemaProperty>;
    required?: string[];
    additionalProperties: false;
  };
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: false;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
  run: (args: Record<string, unknown>) => Promise<ToolResult>;
};

export type ToolResult = { text: string; isError?: boolean };

type JsonRpcId = string | number | null;

export type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: JsonRpcId; result: unknown }
  | {
      jsonrpc: "2.0";
      id: JsonRpcId;
      error: { code: number; message: string };
    };

export const RPC = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

function failure(id: JsonRpcId, code: number, message: string) {
  return { jsonrpc: "2.0" as const, id, error: { code, message } };
}

function success(id: JsonRpcId, result: unknown) {
  return { jsonrpc: "2.0" as const, id, result };
}

/** The version both sides speak: the client's when known, else the newest. */
export function negotiateVersion(requested: unknown) {
  return typeof requested === "string" &&
    (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : MCP_PROTOCOL_VERSIONS[0];
}

/** A version header the server does not speak: rejected with 400. */
export function unsupportedVersionHeader(value: string | null) {
  if (!value) return false;
  return !(MCP_PROTOCOL_VERSIONS as readonly string[]).includes(value);
}

/** Arguments checked against the tool's own schema; a message, or null. */
export function invalidArguments(
  tool: McpTool,
  args: Record<string, unknown>,
): string | null {
  const { properties, required = [] } = tool.inputSchema;
  for (const name of required) {
    const value = args[name];
    if (value === undefined || value === null || value === "")
      return `"${name}" fehlt.`;
  }
  for (const [name, value] of Object.entries(args)) {
    const spec = properties[name];
    if (!spec) return `"${name}" kennt dieses Werkzeug nicht.`;
    if (value === undefined || value === null) continue;
    if (spec.type === "string") {
      if (typeof value !== "string") return `"${name}" muss Text sein.`;
      if (spec.maxLength && value.length > spec.maxLength)
        return `"${name}" ist länger als ${spec.maxLength} Zeichen.`;
      if (spec.minLength && value.trim().length < spec.minLength)
        return `"${name}" ist zu kurz.`;
    }
    if (spec.type === "boolean" && typeof value !== "boolean")
      return `"${name}" muss true oder false sein.`;
  }
  return null;
}

/**
 * One JSON-RPC message in, its response out; null for a notification or a
 * response, which get HTTP 202 and no body.
 */
export async function handleMcpMessage(
  message: unknown,
  tools: readonly McpTool[],
): Promise<JsonRpcResponse | null> {
  if (!message || typeof message !== "object" || Array.isArray(message))
    return failure(null, RPC.invalidRequest, "Invalid Request");
  const rpc = message as Record<string, unknown>;
  const id =
    typeof rpc.id === "string" || typeof rpc.id === "number" ? rpc.id : null;
  if (rpc.jsonrpc !== "2.0")
    return failure(id, RPC.invalidRequest, "Invalid Request");
  // Notifications (no id) and responses to us need no answer.
  if (!("id" in rpc) || typeof rpc.method !== "string") return null;
  const params =
    rpc.params && typeof rpc.params === "object" && !Array.isArray(rpc.params)
      ? (rpc.params as Record<string, unknown>)
      : {};

  switch (rpc.method) {
    case "initialize":
      return success(id, {
        protocolVersion: negotiateVersion(params.protocolVersion),
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    case "ping":
      return success(id, {});
    case "tools/list":
      return success(id, {
        tools: tools.map((tool) => ({
          name: tool.name,
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: tool.annotations,
        })),
      });
    case "tools/call": {
      const tool = tools.find((candidate) => candidate.name === params.name);
      if (!tool)
        return failure(
          id,
          RPC.invalidParams,
          `Unknown tool: ${String(params.name)}`,
        );
      const args =
        params.arguments &&
        typeof params.arguments === "object" &&
        !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      const invalid = invalidArguments(tool, args);
      if (invalid) return failure(id, RPC.invalidParams, invalid);
      let result: ToolResult;
      try {
        result = await tool.run(args);
      } catch {
        // Never the internals: the person reads this in their MCP client.
        result = {
          text: "Osirus konnte das gerade nicht ausführen. Bitte gleich noch einmal versuchen.",
          isError: true,
        };
      }
      return success(id, {
        content: [{ type: "text", text: result.text }],
        isError: Boolean(result.isError),
      });
    }
    default:
      return failure(id, RPC.methodNotFound, "Method not found");
  }
}
