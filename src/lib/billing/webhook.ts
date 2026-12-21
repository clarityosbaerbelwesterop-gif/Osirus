import type Stripe from "stripe";
import { BILLING_CONFIG, isPaidPlan, type PaidPlan } from "./config";

// Stripe webhook handling, kept free of I/O so it is testable: the route
// verifies the signature and passes the event plus the dependencies here.
//
// Every subscription-relevant event re-reads the subscription from Stripe
// rather than trusting the (possibly stale, possibly out-of-order) event
// payload, then upserts one row per subscription keyed to the Osirus user.

export type WebhookDeps = {
  retrieveSubscription(id: string): Promise<Stripe.Subscription>;
  planForPrice(priceId: string | null | undefined): PaidPlan | null;
  claimEvent(id: string, type: string): Promise<boolean>;
  releaseEvent(id: string): Promise<void>;
  userIdForCustomer(customerId: string): Promise<string | null>;
  userExists(userId: string): Promise<boolean>;
  saveCustomer(userId: string, customerId: string): Promise<void>;
  upsertSubscription(row: {
    subscriptionId: string;
    userId: string;
    customerId: string;
    plan: PaidPlan | null;
    priceId: string | null;
    status: string;
    currentPeriodEnd: Date | null;
    cancelAtPeriodEnd: boolean;
    eventCreated: Date;
  }): Promise<void>;
  log?(message: string, data?: Record<string, unknown>): void;
};

export type WebhookResult =
  | {
      handled: true;
      subscriptionId: string;
      status: string;
      plan: PaidPlan | null;
    }
  | { handled: false; reason: string };

const SUBSCRIPTION_EVENTS = new Set([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
]);

const CHECKOUT_EVENTS = new Set([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
]);

/** Every paid invoice (first payment and each renewal): the models' share. */
const INVOICE_EVENTS = new Set(["invoice.paid"]);

export const HANDLED_EVENT_TYPES = [
  ...CHECKOUT_EVENTS,
  ...SUBSCRIPTION_EVENTS,
  ...INVOICE_EVENTS,
];

export function isInvoiceEvent(type: string) {
  return INVOICE_EVENTS.has(type);
}

export type InvoiceDeps = {
  claimEvent(id: string, type: string): Promise<boolean>;
  releaseEvent(id: string): Promise<void>;
  userIdForCustomer(customerId: string): Promise<string | null>;
  /** The Osirus plan a Stripe price id sells; null for any other price. */
  planForPrice(priceId: string): Promise<string | null>;
  recordFunding(invoice: {
    id: string;
    amountPaidCents: number;
    currency: string;
    userId: string | null;
    plan: string | null;
  }): Promise<{ recorded: boolean; status?: string; reason?: string }>;
};

/**
 * The part of a paid invoice that bought an Osirus plan: the plan of its
 * largest Osirus line, and amount_paid in proportion to those lines. Null
 * when no line has an Osirus price; another product sold on the same
 * Stripe account funds no model provider. Subscription invoices carry
 * their few lines in the event (Stripe embeds up to ten).
 */
export async function osirusPartOfInvoice(
  invoice: Pick<Stripe.Invoice, "amount_paid" | "lines">,
  planForPrice: (priceId: string) => Promise<string | null>,
): Promise<{ plan: string; amountPaidCents: number } | null> {
  let totalCents = 0;
  let osirusCents = 0;
  let plan: string | null = null;
  let planCents = 0;
  for (const line of invoice.lines?.data ?? []) {
    const amount = Number(line.amount ?? 0);
    totalCents += amount;
    const price = line.pricing?.price_details?.price;
    const priceId = typeof price === "string" ? price : price?.id;
    const linePlan = priceId ? await planForPrice(priceId) : null;
    if (!linePlan) continue;
    osirusCents += amount;
    if (plan === null || amount > planCents) {
      plan = linePlan;
      planCents = amount;
    }
  }
  if (plan === null) return null;
  const paid = Math.max(0, Number(invoice.amount_paid ?? 0));
  const part =
    osirusCents <= 0
      ? 0
      : totalCents > osirusCents
        ? Math.round((paid * osirusCents) / totalCents)
        : paid;
  return { plan, amountPaidCents: Math.min(paid, part) };
}

/**
 * invoice.paid: the models' share of what an Osirus plan just earned goes
 * to the providers (billing/provider-funding.ts). The plan is the one the
 * invoice sold, not the customer's plan today (an upgrade's proration, a
 * cancelled plan's last invoice). Once per invoice; a failure releases the
 * event so Stripe's retry records it.
 */
export async function handleInvoicePaid(
  event: Stripe.Event,
  deps: InvoiceDeps,
): Promise<{ handled: boolean; reason?: string; status?: string }> {
  if (!(await deps.claimEvent(event.id, event.type)))
    return { handled: false, reason: "duplicate_event" };
  try {
    const invoice = event.data.object as Stripe.Invoice;
    const part = await osirusPartOfInvoice(invoice, deps.planForPrice);
    if (!part) return { handled: false, reason: "not_osirus" };
    const customerId = idOf(invoice.customer as string | { id: string });
    const userId = customerId ? await deps.userIdForCustomer(customerId) : null;
    const result = await deps.recordFunding({
      id: invoice.id ?? event.id,
      amountPaidCents: part.amountPaidCents,
      currency: String(invoice.currency ?? "eur"),
      userId,
      plan: part.plan,
    });
    return {
      handled: result.recorded,
      ...(result.status ? { status: result.status } : {}),
      ...(result.reason ? { reason: result.reason } : {}),
    };
  } catch (error) {
    await deps.releaseEvent(event.id).catch(() => undefined);
    throw error;
  }
}

const idOf = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : (value?.id ?? null);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function candidateUserId(value: unknown) {
  return typeof value === "string" && UUID.test(value) ? value : null;
}

export async function handleStripeEvent(
  event: Stripe.Event,
  deps: WebhookDeps,
): Promise<WebhookResult> {
  const checkout = CHECKOUT_EVENTS.has(event.type);
  if (!checkout && !SUBSCRIPTION_EVENTS.has(event.type))
    return { handled: false, reason: "ignored_event_type" };

  if (!(await deps.claimEvent(event.id, event.type)))
    return { handled: false, reason: "duplicate_event" };

  try {
    let subscriptionId: string | null;
    let customerId: string | null;
    let userHint: string | null = null;

    if (checkout) {
      const session = event.data.object as Stripe.Checkout.Session;
      if (session.mode !== "subscription")
        return { handled: false, reason: "not_a_subscription_checkout" };
      subscriptionId = idOf(session.subscription);
      customerId = idOf(session.customer);
      userHint =
        candidateUserId(session.client_reference_id) ??
        candidateUserId(session.metadata?.userId);
    } else {
      const subscription = event.data.object as Stripe.Subscription;
      subscriptionId = subscription.id;
      customerId = idOf(subscription.customer);
      userHint = candidateUserId(subscription.metadata?.userId);
    }
    if (!subscriptionId || !customerId)
      return { handled: false, reason: "missing_subscription_or_customer" };

    // The current truth, not the event snapshot.
    const subscription = await deps.retrieveSubscription(subscriptionId);
    userHint ??= candidateUserId(subscription.metadata?.userId);

    let userId = await deps.userIdForCustomer(customerId);
    if (!userId && userHint && (await deps.userExists(userHint))) {
      userId = userHint;
      await deps.saveCustomer(userId, customerId);
    }
    if (!userId) {
      deps.log?.("stripe webhook: no Osirus user for customer", {
        eventId: event.id,
        customerId,
      });
      return { handled: false, reason: "unknown_user" };
    }

    return await storeSubscription(subscription, {
      userId,
      customerId,
      eventCreated: new Date(event.created * 1000),
      eventId: event.id,
      deps,
    });
  } catch (error) {
    // Let Stripe retry: forget the claim so the retry is not a "duplicate".
    await deps.releaseEvent(event.id).catch(() => undefined);
    throw error;
  }
}

/**
 * The plan a subscription pays for: its price, mapped by the configured
 * price ids; otherwise the price's own tag, and only then the tag written
 * at checkout. The price is what is paid: after a plan change in the
 * portal the checkout tag still names the old plan.
 */
export function planOfSubscription(
  subscription: Stripe.Subscription,
  planForPrice: WebhookDeps["planForPrice"],
): PaidPlan | null {
  const item = subscription.items.data[0];
  const fromPrice = planForPrice(item?.price?.id ?? null);
  if (fromPrice) return fromPrice;
  for (const tag of [
    item?.price?.metadata?.osirus_plan,
    subscription.metadata?.plan,
  ])
    if (isPaidPlan(tag)) return tag;
  return null;
}

/** One subscription as Stripe has it now, stored for its Osirus user. */
async function storeSubscription(
  subscription: Stripe.Subscription,
  input: {
    userId: string;
    customerId: string;
    eventCreated: Date;
    eventId: string;
    deps: Pick<WebhookDeps, "planForPrice" | "upsertSubscription" | "log">;
  },
): Promise<WebhookResult & { handled: true }> {
  const { deps } = input;
  const item = subscription.items.data[0];
  const priceId = item?.price?.id ?? null;
  const plan = planOfSubscription(subscription, deps.planForPrice);
  if (!plan)
    deps.log?.("stripe webhook: price is not an Osirus plan", {
      eventId: input.eventId,
      priceId,
    });
  await deps.upsertSubscription({
    subscriptionId: subscription.id,
    userId: input.userId,
    customerId: input.customerId,
    plan,
    priceId,
    status: subscription.status,
    currentPeriodEnd: item?.current_period_end
      ? new Date(item.current_period_end * 1000)
      : null,
    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
    eventCreated: input.eventCreated,
  });
  return {
    handled: true,
    subscriptionId: subscription.id,
    status: subscription.status,
    plan:
      plan && BILLING_CONFIG.entitledStatuses.includes(subscription.status)
        ? plan
        : null,
  };
}

export type CheckoutSyncResult =
  | { state: "active"; plan: PaidPlan | null; status: string }
  | { state: "pending" }
  | { state: "refused"; reason: string };

/**
 * The person is back from Stripe Checkout: read that Checkout Session from
 * Stripe and store its subscription at once, instead of waiting for the
 * webhook (which still arrives and finds the same state). Nothing from the
 * browser is trusted but the session id, a lookup key: the session must
 * have been opened for this person (client_reference_id) and belong to
 * their own Stripe customer, and Stripe must report it complete.
 */
export async function syncCheckoutSession(
  input: {
    sessionId: string;
    userId: string;
    now: Date;
    retrieveCheckoutSession(id: string): Promise<Stripe.Checkout.Session>;
    customerIdFor(userId: string): Promise<string | null>;
  },
  deps: Pick<
    WebhookDeps,
    "retrieveSubscription" | "planForPrice" | "upsertSubscription" | "log"
  >,
): Promise<CheckoutSyncResult> {
  const session = await input.retrieveCheckoutSession(input.sessionId);
  if (session.mode !== "subscription")
    return { state: "refused", reason: "not_a_subscription_checkout" };
  if (session.client_reference_id !== input.userId)
    return { state: "refused", reason: "not_this_person" };
  const customerId = idOf(session.customer);
  const ownCustomer = await input.customerIdFor(input.userId);
  if (!customerId || !ownCustomer || customerId !== ownCustomer)
    return { state: "refused", reason: "not_this_customer" };
  const subscriptionId = idOf(session.subscription);
  if (session.status !== "complete" || !subscriptionId)
    return { state: "pending" };
  const subscription = await deps.retrieveSubscription(subscriptionId);
  if (idOf(subscription.customer) !== ownCustomer)
    return { state: "refused", reason: "not_this_customer" };
  // A second before now (Stripe's event times are whole seconds): every
  // webhook event about a later change is still applied over this.
  const stamp = new Date(Math.floor(input.now.getTime() / 1000) * 1000 - 1000);
  const stored = await storeSubscription(subscription, {
    userId: input.userId,
    customerId: ownCustomer,
    eventCreated: stamp,
    eventId: `checkout_return:${session.id}`,
    deps,
  });
  return { state: "active", plan: stored.plan, status: stored.status };
}
