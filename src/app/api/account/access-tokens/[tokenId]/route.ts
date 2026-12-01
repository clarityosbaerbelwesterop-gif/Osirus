import { guardAction, json } from "@/lib/product/api";
import { revokeAccessToken } from "@/lib/mcp-server/tokens";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Revokes one of the person's own tokens; it stops working at once. */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ tokenId: string }> },
) {
  const guard = await guardAction(request, {
    route: "account.access-tokens.revoke",
    limit: 30,
  });
  if (!guard.ok) return guard.response;
  const { tokenId } = await params;
  if (!UUID.test(tokenId)) return json({ error: "not_found" }, 404);
  const revoked = await revokeAccessToken(guard.identity, tokenId);
  return revoked ? json({ ok: true }) : json({ error: "not_found" }, 404);
}
