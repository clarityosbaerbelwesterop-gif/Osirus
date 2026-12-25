import { authConfigured } from "@/lib/auth/server";
import { isFreeTierEnabled } from "@/lib/billing/config";
import {
  quotaEnforced,
  quotaStatusFor,
  upgradesAvailable,
} from "@/lib/billing/enforce";
import { serializeQuota } from "@/lib/billing/quota";
import { currentSubscription } from "@/lib/billing/store";
import { mayWork, onlyOwnKeysLeft } from "@/lib/byok/carry-on";
import { apiIdentity, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The signed-in user's plan and, per window (5 hours, 7 days), the budget,
 * what is spent, what remains and when it refills. Amounts are USD
 * (UNOROUTER model cost). Users without a paid plan are reported as plan
 * "free" while the free tier is on; `upgradeAvailable` says whether the UI
 * should offer upgrading next to waiting.
 */
export async function GET() {
  if (!authConfigured) return json({ error: "unauthorized" }, 401);
  const identity = await apiIdentity();
  if (!identity) return json({ error: "unauthorized" }, 401);
  const [status, subscription] = await Promise.all([
    quotaStatusFor(identity.userId),
    currentSubscription(identity.userId),
  ]);
  const access = {
    unlimited: false,
    freeOnly: status.plan === "free",
    quota: status,
  };
  return json({
    enforced: quotaEnforced(),
    freeTierEnabled: isFreeTierEnabled(),
    upgradesAvailable: upgradesAvailable(),
    subscription: subscription
      ? {
          plan: subscription.plan,
          status: subscription.status,
          currentPeriodEnd: subscription.current_period_end
            ? new Date(subscription.current_period_end).toISOString()
            : null,
          cancelAtPeriodEnd: subscription.cancel_at_period_end,
        }
      : null,
    // The budget is used up and the person's own keys carry on (paid plans).
    ownKeysCarryOn:
      onlyOwnKeysLeft(access) && (await mayWork(identity, access)),
    ...serializeQuota(status),
  });
}
