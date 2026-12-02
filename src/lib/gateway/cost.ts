import { BILLING_CONFIG } from "@/lib/billing/config";
import type { GatewayModel } from "./models";
import { cachedInputFactor } from "./prompt-cache";
import type { GatewayUsage } from "./stream";

// What one gateway call counts against the person's usage windows. Pure, so
// the chat route and the runtime's GatewayProvider charge the same way.

/** Used when a paid model publishes no price: deliberately not cheap. */
const UNKNOWN_PRICE = { input: 3, output: 15 };

export function estimateTokens(text: string) {
  return Math.ceil(text.length / 4);
}

/**
 * USD one call counts against the person's windows: the provider's figure,
 * else the list price, else a conservative estimate. Free models count at
 * the shadow price (BILLING_CONFIG.freeModelShadowUsdPerMillion).
 */
export function callCostUsd(
  model: Pick<
    GatewayModel,
    "free" | "inputPerMillionUsd" | "outputPerMillionUsd"
  > & { id?: string },
  usage: GatewayUsage,
) {
  // The provider's own figure already carries its cache discount.
  if (typeof usage.costUsd === "number" && usage.costUsd > 0)
    return usage.costUsd;
  const price = model.free
    ? BILLING_CONFIG.freeModelShadowUsdPerMillion
    : {
        input: model.inputPerMillionUsd ?? UNKNOWN_PRICE.input,
        output: model.outputPerMillionUsd ?? UNKNOWN_PRICE.output,
      };
  // Input read from the provider's prompt cache is billed at its cached
  // rate (a tenth for most frontier vendors); the person's windows are
  // charged the same, so a long conversation costs them a fraction too.
  const input = usage.inputTokens ?? 0;
  const cached = Math.min(Math.max(usage.cachedInputTokens ?? 0, 0), input);
  const factor = cachedInputFactor(model.id ?? "");
  return (
    ((input - cached) * price.input +
      cached * price.input * factor +
      (usage.outputTokens ?? 0) * price.output) /
    1_000_000
  );
}

/**
 * What the provider's prompt cache took off a paid call's input price (USD,
 * at list prices). Free models save nothing.
 */
export function promptCacheSavedUsd(
  model: Pick<GatewayModel, "free" | "inputPerMillionUsd"> & { id?: string },
  usage: GatewayUsage,
) {
  if (model.free) return 0;
  const input = usage.inputTokens ?? 0;
  const cached = Math.min(Math.max(usage.cachedInputTokens ?? 0, 0), input);
  if (!cached) return 0;
  const price = model.inputPerMillionUsd ?? UNKNOWN_PRICE.input;
  return (cached * price * (1 - cachedInputFactor(model.id ?? ""))) / 1_000_000;
}
