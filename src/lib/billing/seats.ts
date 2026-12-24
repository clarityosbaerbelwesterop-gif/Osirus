import "server-only";
import { createHash } from "node:crypto";
import type Stripe from "stripe";
import {
  BILLING_CONFIG,
  isTeamPlan,
  MAX_TEAM_SEATS,
  MIN_TEAM_SEATS,
  TEAM_PLANS,
  type TeamPlan,
} from "./config";
import { planForPrice, resolvePriceId } from "./stripe";
import { planOfSubscription } from "./webhook";

// More or fewer seats, the other plan per seat, or a team plan instead of a
// personal one, on a subscription that already runs. The change is made and
// paid in Stripe's customer portal: it shows the amount before anything is
// booked, asks the bank again where it has to, and changes the one
// subscription a person has. Osirus learns of it as of every change, from
// the webhook.
//
// The portal needs a configuration that names the plans per seat. It is a
// second one next to the account's default, so that the default portal goes
// on offering the personal plans only; it is made once, on the first change
// of seats, and found again by its tag.

/** The tag; a changed set of features gets a new one. */
const CONFIGURATION = "seats-1";

const configurations = new Map<string, string>();

/** The portal configuration for team plans, or null when Stripe has no price for them. */
export async function seatPortalConfiguration(
  client: Stripe,
): Promise<string | null> {
  const prices: string[] = [];
  for (const plan of TEAM_PLANS) {
    const price = await resolvePriceId(plan);
    if (!price) return null;
    prices.push(price);
  }
  const key = `${CONFIGURATION}:${prices.join(",")}`;
  const cached = configurations.get(key);
  if (cached) return cached;

  const { data } = await client.billingPortal.configurations.list({
    active: true,
    limit: 100,
  });
  const existing = data.find((one) => one.metadata?.osirus_portal === key);
  if (existing) {
    configurations.set(key, existing.id);
    return existing.id;
  }

  const products = await Promise.all(
    prices.map(async (id) => {
      const { product } = await client.prices.retrieve(id);
      return {
        product: typeof product === "string" ? product : product.id,
        prices: [id],
        adjustable_quantity: {
          enabled: true,
          minimum: MIN_TEAM_SEATS,
          maximum: MAX_TEAM_SEATS,
        },
      };
    }),
  );
  const created = await client.billingPortal.configurations.create(
    {
      name: "Osirus Team und Business",
      business_profile: { headline: "Osirus: Team-Abo verwalten" },
      metadata: { osirus_portal: key },
      features: {
        customer_update: {
          enabled: true,
          allowed_updates: ["email", "name", "address", "tax_id"],
        },
        invoice_history: { enabled: true },
        payment_method_update: { enabled: true },
        subscription_cancel: { enabled: true, mode: "at_period_end" },
        subscription_update: {
          enabled: true,
          default_allowed_updates: ["price", "quantity"],
          // Added seats are paid when they are added, not with the next
          // invoice; for fewer seats the rest of the month is credited.
          proration_behavior: "always_invoice",
          // The free week of Pro does not become a free week for a team.
          trial_update_behavior: "end_trial",
          products,
        },
      },
    },
    {
      idempotencyKey: `osirus-portal-${createHash("sha256").update(key).digest("hex").slice(0, 32)}`,
    },
  );
  configurations.set(key, created.id);
  return created.id;
}

/** For tests: forget which configuration was found. */
export function forgetSeatPortalConfiguration() {
  configurations.clear();
}

export type SeatChange =
  { url: string } | { status: number; error: string; message: string };

const UNAVAILABLE = {
  status: 503,
  error: "plan_not_configured",
  message:
    "Die Buchung ist gerade nicht verfügbar. Es wurde nichts geändert; bitte versuch es später noch einmal.",
};

/**
 * The portal page on which the lead confirms the change, or why it cannot be
 * made now. `running` are the customer's subscriptions that still bill or
 * can bill again; there is at least one.
 */
export async function seatChange(input: {
  client: Stripe;
  customer: string;
  running: Stripe.Subscription[];
  plan: TeamPlan;
  seats: number;
  price: string;
  /** Where the person comes back to; `changed` after a confirmed change. */
  returnUrl: string;
}): Promise<SeatChange> {
  const [subscription] = input.running;
  const item = subscription?.items.data[0];
  if (input.running.length > 1)
    return {
      status: 409,
      error: "subscription_unclear",
      message:
        "Zu deinem Konto gehört mehr als ein laufendes Abo. Kündige zuerst das, was du nicht mehr brauchst, über „Abo und Rechnungen verwalten“.",
    };
  const current =
    subscription && planOfSubscription(subscription, planForPrice);
  if (!item || !current || subscription.items.data.length !== 1)
    return {
      status: 409,
      error: "subscription_unclear",
      message:
        "Dein laufendes Abo lässt sich hier nicht auf ein Team umstellen. Schreib uns kurz, wir klären das mit dir.",
    };
  if (subscription.status !== "active" && subscription.status !== "trialing")
    return {
      status: 409,
      error: "payment_open",
      message:
        "Eine Zahlung zu deinem Abo ist noch offen. Bezahle sie zuerst über „Abo und Rechnungen verwalten“, dann kannst du Plätze ändern.",
    };
  if (subscription.cancel_at_period_end || subscription.cancel_at)
    return {
      status: 409,
      error: "subscription_cancelled",
      message:
        "Dein Abo ist gekündigt. Nimm die Kündigung zuerst über „Abo und Rechnungen verwalten“ zurück, dann kannst du Plätze ändern.",
    };
  if (item.price.id === input.price && item.quantity === input.seats)
    return {
      status: 409,
      error: "nothing_to_change",
      message: "Genau so ist dein Team schon gebucht.",
    };
  try {
    const configuration = await seatPortalConfiguration(input.client);
    if (!configuration) return UNAVAILABLE;
    const session = await input.client.billingPortal.sessions.create({
      customer: input.customer,
      configuration,
      return_url: input.returnUrl,
      flow_data: {
        type: "subscription_update_confirm",
        subscription_update_confirm: {
          subscription: subscription.id,
          items: [{ id: item.id, price: input.price, quantity: input.seats }],
        },
        after_completion: {
          type: "redirect",
          redirect: { return_url: `${input.returnUrl}?plaetze=geaendert` },
        },
      },
    });
    return { url: session.url };
  } catch (error) {
    console.error(
      "billing.seats portal failed",
      error instanceof Error ? error.message : "unknown",
    );
    // A personal plan can always make room the slow way.
    return isTeamPlan(current)
      ? UNAVAILABLE
      : {
          ...UNAVAILABLE,
          message: `Dein Plan ${BILLING_CONFIG.plans[current].label} lässt sich gerade nicht umstellen, es wurde nichts geändert. Versuch es später noch einmal, oder kündige ihn über „Abo und Rechnungen verwalten“ und buche die Plätze, sobald er endet.`,
        };
  }
}
