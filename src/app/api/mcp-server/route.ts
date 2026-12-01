import { publicSiteUrl } from "@/app/site-url";
import {
  handleMcpMessage,
  RPC,
  unsupportedVersionHeader,
  type JsonRpcResponse,
} from "@/lib/mcp-server/protocol";
import { authenticateAccessToken } from "@/lib/mcp-server/tokens";
import { osirusTools } from "@/lib/mcp-server/tools";
import { readJsonBody } from "@/lib/security/request";
import { enforceRateLimit, RateLimitError } from "@/lib/security/rate-limit";

// Osirus as an MCP server (customer review 2026-12-01): Claude Code,
// Cursor and other MCP clients reach a person's Osirus with a personal
// access token from Settings → KI-Tools (MCP). Streamable HTTP without
// state: every POST carries one JSON-RPC message (or a batch) and gets a
// JSON answer; there is no event stream to GET.
//
//   claude mcp add --transport http osirus https://osirus-ai.com/api/mcp-server \
//     --header "Authorization: Bearer osk_…"

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// ask_osirus and ask_bot wait for a model's whole answer.
export const maxDuration = 300;

const BODY_LIMIT = 256 * 1024;
const PER_MINUTE = 60;

function reply(body: unknown, status = 200, headers: HeadersInit = {}) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: {
      ...(body === null ? {} : { "content-type": "application/json" }),
      "cache-control": "no-store",
      ...headers,
    },
  });
}

function rpcError(code: number, message: string, status = 200) {
  return reply({ jsonrpc: "2.0", id: null, error: { code, message } }, status);
}

/**
 * Browsers send an Origin; MCP clients do not. A foreign Origin is refused
 * (the specification's guard against DNS rebinding); our own is fine.
 */
function foreignOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin !== publicSiteUrl().origin;
  } catch {
    return true;
  }
}

function bearer(request: Request) {
  const header = request.headers.get("authorization") ?? "";
  return /^Bearer\s+(\S+)\s*$/i.exec(header)?.[1] ?? "";
}

export async function POST(request: Request) {
  if (foreignOrigin(request)) return reply({ error: "invalid_origin" }, 403);
  if (unsupportedVersionHeader(request.headers.get("mcp-protocol-version")))
    return rpcError(
      RPC.invalidRequest,
      "Unsupported MCP-Protocol-Version",
      400,
    );

  const owner = await authenticateAccessToken(bearer(request)).catch(
    () => null,
  );
  if (!owner)
    return reply(
      {
        error: "unauthorized",
        message:
          "Ein gültiges Osirus-Zugangstoken ist nötig (Authorization: Bearer osk_…). Erstellen unter Einstellungen → KI-Tools (MCP).",
      },
      401,
      { "www-authenticate": 'Bearer realm="osirus", error="invalid_token"' },
    );

  try {
    await enforceRateLimit({
      subject: `token:${owner.tokenId}`,
      route: "mcp-server",
      limit: PER_MINUTE,
    });
  } catch (error) {
    return error instanceof RateLimitError
      ? reply({ error: "rate_limited" }, 429, { "retry-after": "60" })
      : reply({ error: "unavailable" }, 503);
  }

  const body = await readJsonBody(request, BODY_LIMIT);
  if (!body.ok)
    return body.error === "payload_too_large"
      ? reply({ error: "payload_too_large" }, 413)
      : rpcError(RPC.parse, "Parse error");

  const tools = osirusTools(owner);
  if (Array.isArray(body.value)) {
    if (!body.value.length)
      return rpcError(RPC.invalidRequest, "Invalid Request");
    const answers = (
      await Promise.all(
        body.value
          .slice(0, 20)
          .map((message) => handleMcpMessage(message, tools)),
      )
    ).filter((answer): answer is JsonRpcResponse => answer !== null);
    return answers.length ? reply(answers) : reply(null, 202);
  }
  const answer = await handleMcpMessage(body.value, tools);
  return answer ? reply(answer) : reply(null, 202);
}

/** No server-sent event stream: every answer comes with its POST. */
export function GET() {
  return reply({ error: "method_not_allowed" }, 405, { allow: "POST" });
}

export function DELETE() {
  return reply({ error: "method_not_allowed" }, 405, { allow: "POST" });
}
