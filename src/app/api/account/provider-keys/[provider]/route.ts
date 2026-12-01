import { deleteOwnKey } from "@/lib/byok/store";
import { isOwnProviderId } from "@/lib/gateway/providers";
import { guardAction, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Deletes the person's own key for one provider; Osirus answers on its own models again. */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ provider: string }> },
) {
  const guard = await guardAction(request, {
    route: "account.provider-keys.delete",
    limit: 30,
  });
  if (!guard.ok) return guard.response;
  const { provider } = await params;
  if (!isOwnProviderId(provider)) return json({ error: "not_found" }, 404);
  const deleted = await deleteOwnKey(guard.identity, provider);
  return deleted ? json({ ok: true }) : json({ error: "not_found" }, 404);
}
