import { json } from "@/lib/product/api";
import { modelAccessFor, modelAllowed } from "@/lib/gateway/access";
import {
  curatedModels,
  listGatewayModels,
  publicModel,
  publicModelId,
  uniqueByName,
} from "@/lib/gateway/models";
import { candidatesFor } from "@/lib/gateway/routing";
import { loadProductSession } from "@/lib/product/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Opaque ids and classes for a signed-in session. Display names stay on
 * the server. Code does not show a picker; the server chooses.
 */
export async function GET() {
  const session = await loadProductSession();
  if (!session) return json({ error: "unauthorized" }, 401);
  const [access, listing] = await Promise.all([
    modelAccessFor({
      userId: session.identity.userId,
      email: session.user.email,
      emailVerified: session.user.emailVerified,
    }),
    listGatewayModels(),
  ]);
  const allowed = listing.models.filter((model) => modelAllowed(model, access));
  const models = uniqueByName(allowed);
  // Chosen among the listed copies, so the default is always in the list.
  const best = candidatesFor(models, "top", { coding: true, limit: 1 })[0];
  const featured = curatedModels(models, { keep: best ? [best.ref] : [] });
  return json({
    models: models.map(publicModel),
    // The short list the picker shows first; the rest stays searchable.
    featuredIds: featured.map((model) => publicModelId(model.ref)),
    defaultId: best ? publicModelId(best.ref) : null,
    freeOnly: access.freeOnly,
  });
}
