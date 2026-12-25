import "server-only";
import type { ModelAccess } from "../gateway/access";
import { ownKeyModels, ownProviderSpecs } from "./store";
import type { GatewayModel } from "../gateway/models";
import type { ProviderSpec } from "../gateway/providers";

// The plan's budget covers what Osirus pays for. A call on the person's own
// key (bring your own key) is billed by their provider, so a used-up budget
// ends the work on Osirus' models and not the work itself: chat, bots, Code
// and Cloud Agents carry on with the models that key reaches, and with
// nothing else. The guard around every model call holds the same line
// (billing/enforce.ts).

type KeyOwner = { userId: string; workspaceId: string };

/** The plan includes own keys, and its budget is what stands in the way. */
export function onlyOwnKeysLeft(access: ModelAccess) {
  return (
    !access.freeOnly &&
    access.quota !== null &&
    !access.quota.allowed &&
    access.quota.reason === "quota_exhausted"
  );
}

export type OwnKeys = { own: ProviderSpec[]; ownModels: GatewayModel[] };

/** The person's keys and the models they reach; none on the free plan. */
export async function ownKeysOf(
  identity: KeyOwner,
  access: ModelAccess,
): Promise<OwnKeys> {
  // Without a plan there is nothing to carry on.
  if (access.freeOnly || access.quota?.reason === "no_subscription")
    return { own: [], ownModels: [] };
  const own = await ownProviderSpecs(identity).catch(() => []);
  const ownModels = own.length
    ? await ownKeyModels(identity, own).catch(() => [])
    : [];
  return { own, ownModels };
}

/** True when nothing stands in the way, or the person's own keys lead past it. */
export async function mayWork(identity: KeyOwner, access: ModelAccess) {
  if (!access.quota || access.quota.allowed) return true;
  if (!onlyOwnKeysLeft(access)) return false;
  return (await ownKeysOf(identity, access)).ownModels.length > 0;
}
