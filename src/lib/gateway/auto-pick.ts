import { modelPenalty, verifiedBackup, verifiedLead } from "./models";
import type { GatewayModel } from "./models";
import { measuredLead, measuredPenalty, type MeasuredStat } from "./measured";
import { candidatesFor } from "./routing";

/**
 * The model a run gets when the person chose none (Code's default): the
 * strongest of the plan, the models production measured answering first.
 * A model that is slow or failing, live on this instance or as measured
 * across instances, ranks behind the rest.
 */
export function automaticPick(
  pool: readonly GatewayModel[],
  measured: ReadonlyMap<string, MeasuredStat>,
  options: { coding: boolean },
): GatewayModel | undefined {
  const tier = "top";
  return candidatesFor(pool, tier, {
    coding: options.coding,
    limit: 1,
    penalty: (ref) => modelPenalty(ref) + measuredPenalty(measured.get(ref)),
    // Measured models first: a ranked guess may be one the service no
    // longer serves, and a run pins its model for every step. One measured
    // as slow or failing does not lead.
    lead: measuredLead(
      [...verifiedLead(pool, tier), ...verifiedBackup(pool)],
      measured,
    ),
  })[0];
}
