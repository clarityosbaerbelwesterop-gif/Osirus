import "server-only";

/**
 * Whether a person is on a paid plan (an entitled subscription) or is an
 * owner. What costs the operator real money per use -- phone calls on the
 * platform's Twilio account, a bot computer with the whole internet -- is
 * for them; the free plan keeps the bounded version.
 */
export async function hasPaidAccess(userId: string): Promise<boolean> {
  const { isOwnerUser } = await import("../gateway/owners");
  if (await isOwnerUser(userId).catch(() => false)) return true;
  const [{ currentSubscription }, { BILLING_CONFIG }] = await Promise.all([
    import("./store"),
    import("./config"),
  ]);
  const subscription = await currentSubscription(userId).catch(() => null);
  return Boolean(
    subscription &&
    BILLING_CONFIG.entitledStatuses.includes(subscription.status),
  );
}
