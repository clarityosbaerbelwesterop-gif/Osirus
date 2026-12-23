import { unoRouterOnly } from "@/lib/env";
import { currentRef } from "@/lib/gateway/model-source";
import { GatewayProvider } from "@/lib/gateway/provider";
import type { ModelProvider } from "@/lib/models/provider";
import { UnoRouterProvider } from "@/lib/models/unorouter";

/**
 * The provider of a run that names no model: the older router with its pool
 * of free models, or, while UnoRouter is the only source and has no free
 * model worth asking, the small model every plan includes.
 */
export function unpinnedProvider(): ModelProvider {
  return unoRouterOnly()
    ? new GatewayProvider({
        ref: currentRef(""),
        autoFallback: true,
        routeByHealth: true,
      })
    : new UnoRouterProvider();
}
