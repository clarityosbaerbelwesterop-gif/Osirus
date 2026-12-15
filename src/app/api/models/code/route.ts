import { json } from "@/lib/product/api";
import { ownKeyModels, ownProviderSpecs } from "@/lib/byok/store";
import { modelAccessFor, modelAllowed } from "@/lib/gateway/access";
import { codeModeEntries, codeStandardEntry } from "@/lib/gateway/code-modes";
import { measuredModelStats } from "@/lib/gateway/measured-store";
import {
  listGatewayModels,
  publicCodeModel,
  publicModelId,
  uniqueByName,
} from "@/lib/gateway/models";
import { candidatesFor } from "@/lib/gateway/routing";
import { loadProductSession } from "@/lib/product/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The Code picker. Same catalog as GET /api/models, plus the display name.
 * Names stay off GET /api/models, chat, bot cards, SSE and MCP. A name here
 * is the catalog label, not the provider and not the model reference.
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
  // Bring your own key (paid plans): the person's own models first, so a
  // name both offer is the one on their key (billed by their provider).
  const own = access.freeOnly
    ? []
    : await ownProviderSpecs(session.identity).catch(() => []);
  const ownModels = own.length
    ? await ownKeyModels(session.identity, own).catch(() => [])
    : [];
  const models = uniqueByName([...ownModels, ...allowed]);
  const best = candidatesFor(models, "top", { coding: true, limit: 1 })[0];
  // Auto (the picker's own entry), Osirus Standard, and the modes this plan
  // can run now (code-modes.ts). The short list adds the person's own-key
  // models; every other model is one search or "all models" away.
  const standard = codeStandardEntry(access);
  const modes = access.freeOnly
    ? []
    : codeModeEntries(
        allowed,
        await measuredModelStats().catch(() => new Map()),
        access,
      );
  const ownIds = new Set(ownModels.map((model) => model.ref));
  return json({
    models: [standard, ...modes, ...models.map(publicCodeModel)],
    featuredIds: [
      standard.id,
      ...modes.map((mode) => mode.id),
      ...models
        .filter((model) => ownIds.has(model.ref))
        .map((model) => publicModelId(model.ref)),
    ],
    defaultId: best ? publicModelId(best.ref) : null,
    freeOnly: access.freeOnly,
    // Auto is a choice: omit the model and the server picks, as before.
    auto: true,
  });
}
