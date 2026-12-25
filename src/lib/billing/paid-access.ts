import "server-only";

/**
 * Whether a person is on a paid plan (an entitled subscription of their own,
 * or a seat in a team that is paid for) or is an owner. What costs the
 * operator real money per use -- phone calls on the platform's Twilio
 * account, a bot computer with the whole internet -- is for them; the free
 * plan keeps the bounded version.
 */
export async function hasPaidAccess(userId: string): Promise<boolean> {
  const { isOwnerUser } = await import("../gateway/owners");
  if (await isOwnerUser(userId).catch(() => false)) return true;
  const [
    { currentSubscription },
    { BILLING_CONFIG, isTeamPlan },
    { teamSeatOf },
  ] = await Promise.all([
    import("./store"),
    import("./config"),
    import("../teams/seat"),
  ]);
  const [subscription, seat] = await Promise.all([
    currentSubscription(userId).catch(() => null),
    teamSeatOf(userId).catch(() => null),
  ]);
  if (seat) return true;
  // A team plan pays for seats: it counts through a seat only.
  return Boolean(
    subscription &&
    !isTeamPlan(subscription.plan) &&
    BILLING_CONFIG.entitledStatuses.includes(subscription.status),
  );
}
