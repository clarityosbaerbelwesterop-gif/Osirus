import { z } from "zod";
import { modelAccessFor } from "@/lib/gateway/access";
import {
  listOwnKeys,
  OWN_PROVIDER_IDS,
  OwnKeyRejectedError,
  saveOwnKey,
} from "@/lib/byok/store";
import { loadProductSession } from "@/lib/product/session";
import { guardRead, guardWrite, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Bring your own key (Settings → Eigene Schlüssel). The key is checked
// against the provider before it is kept, sealed, and never sent back.

const Save = z
  .object({
    provider: z.enum(OWN_PROVIDER_IDS),
    key: z.string().trim().min(8).max(500),
  })
  .strict();

export async function GET() {
  const guard = await guardRead({ route: "account.provider-keys", limit: 60 });
  if (!guard.ok) return guard.response;
  return json({ keys: await listOwnKeys(guard.identity) });
}

export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema: Save,
    route: "account.provider-keys.save",
    limit: 10,
  });
  if (!guard.ok) return guard.response;
  // Own keys answer for paid plans (the free plan runs on free models).
  const session = await loadProductSession();
  const access = await modelAccessFor({
    userId: guard.identity.userId,
    email: session?.user.email ?? null,
    emailVerified: session?.user.emailVerified,
  });
  if (access.freeOnly)
    return json(
      {
        error: "plan_required",
        message:
          "Eigene Schlüssel gibt es ab Pro (auch in der kostenlosen Testwoche).",
      },
      402,
    );
  try {
    const saved = await saveOwnKey(
      guard.identity,
      guard.body.provider,
      guard.body.key,
    );
    return json({ key: saved }, 201);
  } catch (error) {
    if (error instanceof OwnKeyRejectedError)
      return json({ error: error.code, message: error.message }, 422);
    throw error;
  }
}
