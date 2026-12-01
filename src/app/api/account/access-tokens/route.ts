import { z } from "zod";
import { guardRead, guardWrite, json } from "@/lib/product/api";
import {
  createAccessToken,
  listAccessTokens,
  TooManyTokensError,
} from "@/lib/mcp-server/tokens";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Personal access tokens for Osirus as an MCP server (Settings → KI-Tools).
// The token is in the POST answer once and never again.

const Create = z
  .object({
    name: z.string().trim().min(1).max(80),
    expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
  })
  .strict();

export async function GET() {
  const guard = await guardRead({ route: "account.access-tokens", limit: 60 });
  if (!guard.ok) return guard.response;
  return json({ tokens: await listAccessTokens(guard.identity) });
}

export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema: Create,
    route: "account.access-tokens.create",
    limit: 10,
  });
  if (!guard.ok) return guard.response;
  try {
    const created = await createAccessToken(guard.identity, guard.body);
    return json({ token: created }, 201);
  } catch (error) {
    if (error instanceof TooManyTokensError)
      return json({ error: error.code, message: error.message }, 409);
    throw error;
  }
}
