import { z } from "zod";
import { isOwnerUser } from "@/lib/gateway/owners";
import {
  isPoolService,
  PoolKeyRejectedError,
  savePoolKey,
  type PoolService,
} from "@/lib/gateway/platform-key-admin";
import { listPoolKeys } from "@/lib/gateway/platform-key-store";
import { guardRead, guardWrite, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The owner's key pool (Settings → Modelle). Only a verified owner sign-in
// reaches it; to everyone else the route does not exist. A key is checked
// with its service before it is kept, sealed, and never sent back.

const Save = z
  .object({
    service: z.string().refine(isPoolService),
    key: z.string().trim().min(8).max(500),
  })
  .strict();

export async function GET() {
  const guard = await guardRead({ route: "owner.model-keys", limit: 60 });
  if (!guard.ok) return guard.response;
  if (!(await isOwnerUser(guard.identity.userId)))
    return json({ error: "not_found" }, 404);
  return json({ keys: await listPoolKeys() });
}

export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema: Save,
    route: "owner.model-keys.save",
    limit: 20,
  });
  if (!guard.ok) return guard.response;
  if (!(await isOwnerUser(guard.identity.userId)))
    return json({ error: "not_found" }, 404);
  try {
    const saved = await savePoolKey({
      service: guard.body.service as PoolService,
      key: guard.body.key,
      userId: guard.identity.userId,
    });
    return json({ key: saved }, 201);
  } catch (error) {
    if (error instanceof PoolKeyRejectedError)
      return json({ error: error.code, message: error.message }, 422);
    throw error;
  }
}
