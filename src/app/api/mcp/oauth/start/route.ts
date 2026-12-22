import { z } from "zod";
import { connectorKeyConfigured } from "@/lib/connectors/crypto";
import { OAuthError } from "@/lib/connectors/oauth-client";
import { startSignIn } from "@/lib/connectors/sign-in";
import { guardWrite, json } from "@/lib/product/api";
import { OutboundBlockedError } from "@/lib/security/outbound";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const schema = z.union([
  z.object({ tile: z.string().max(40) }).strict(),
  z.object({ serverId: z.string().uuid() }).strict(),
  z
    .object({
      name: z.string().trim().min(1).max(80),
      url: z.string().trim().min(9).max(500),
    })
    .strict(),
]);

/** Where to send the person to sign in to a service. */
export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema,
    route: "mcp.sign-in",
    limit: 12,
    maxBytes: 2 * 1024,
  });
  if (!guard.ok) return guard.response;
  if (!connectorKeyConfigured())
    return json({ error: "connector_key_not_configured" }, 503);
  try {
    return json({
      url: await startSignIn(
        guard.identity,
        guard.body,
        new URL(request.url).origin,
      ),
    });
  } catch (error) {
    if (error instanceof OutboundBlockedError)
      return json({ error: error.reason }, 400);
    if (error instanceof OAuthError)
      return json(
        { error: error.code },
        error.code === "unreachable" ? 502 : 409,
      );
    throw error;
  }
}
