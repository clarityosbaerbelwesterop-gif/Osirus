import { isOwnerUser } from "@/lib/gateway/owners";
import { isPoolService } from "@/lib/gateway/platform-key-admin";
import { deletePoolKey } from "@/lib/gateway/platform-key-store";
import { guardAction, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Removes a pool key; the environment's key for that service applies again. */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ service: string }> },
) {
  const guard = await guardAction(request, {
    route: "owner.model-keys.delete",
    limit: 30,
  });
  if (!guard.ok) return guard.response;
  if (!(await isOwnerUser(guard.identity.userId)))
    return json({ error: "not_found" }, 404);
  const { service } = await params;
  if (!isPoolService(service)) return json({ error: "not_found" }, 404);
  const deleted = await deletePoolKey(service);
  return deleted ? json({ ok: true }) : json({ error: "not_found" }, 404);
}
