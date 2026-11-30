import { z } from "zod";
import { customerIdFor, upsertSubscription } from "@/lib/billing/store";
import { billingConfigured, planForPrice, stripe } from "@/lib/billing/stripe";
import { syncCheckoutSession } from "@/lib/billing/webhook";
import { guardWrite, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// Back from Stripe Checkout (success_url carries the Checkout Session id):
// the plan is unlocked from what Stripe itself reports for that session,
// at once, without waiting for the webhook. See syncCheckoutSession for
// what is checked; the browser only supplies the id to look up.

const schema = z.object({
  sessionId: z.string().regex(/^cs_(live|test)_[A-Za-z0-9]{8,240}$/),
});

export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema,
    route: "billing.sync",
    limit: 20,
    maxBytes: 1024,
  });
  if (!guard.ok) return guard.response;
  if (!billingConfigured())
    return json({ error: "billing_not_configured" }, 503);
  const client = stripe();
  try {
    const result = await syncCheckoutSession(
      {
        sessionId: guard.body.sessionId,
        userId: guard.identity.userId,
        now: new Date(),
        retrieveCheckoutSession: (id) => client.checkout.sessions.retrieve(id),
        customerIdFor,
      },
      {
        retrieveSubscription: (id) => client.subscriptions.retrieve(id),
        planForPrice: (priceId) => planForPrice(priceId),
        upsertSubscription,
        log: (message, data) => console.warn(message, data),
      },
    );
    if (result.state === "refused") {
      console.warn("billing.sync refused", { reason: result.reason });
      return json({ error: "not_found" }, 404);
    }
    return json(result);
  } catch (error) {
    // An unknown or foreign session id is Stripe's 404; say nothing more.
    const status = (error as { statusCode?: unknown } | null)?.statusCode;
    if (status === 404) return json({ error: "not_found" }, 404);
    console.error("billing.sync failed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return json({ error: "sync_failed" }, 502);
  }
}
