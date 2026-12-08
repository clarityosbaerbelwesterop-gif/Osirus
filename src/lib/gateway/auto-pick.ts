import type { ModelRole } from "@/lib/models/provider";
import { modelPenalty, verifiedBackup, verifiedLead } from "./models";
import type { GatewayModel } from "./models";
import {
  MIN_MEASURED_CALLS,
  measuredLead,
  measuredPenalty,
  type MeasuredStat,
} from "./measured";
import {
  knownOpenRouterFunding,
  knownUnoRouterFunding,
} from "./provider-credit";
import { isGatewayRef } from "./providers";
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

/**
 * Code's pair on a paid plan (owner's decision 2026-12-08): GPT-6 Astra
 * analyses the task, plans and reviews; GPT-6.1 Sol (else GPT-6 Sol)
 * carries out the steps at under a quarter of Astra's price per token.
 * Earlier entries are preferred.
 */
export const CODE_HYBRID = {
  planners: ["gpt-6-astra"],
  executors: ["gpt-6.1-sol", "gpt-6-sol"],
} as const;

/**
 * The services the pair may run on, preferred first: the two whose balance
 * the platform reads (provider-credit.ts). UnoRouter is the owner's choice
 * (cheaper, caches more).
 */
const HYBRID_PROVIDERS = ["unorouter", "openrouter"] as const;

/** The roles the executor answers; analysis (THINKING) and review (VERIFY) stay with the planner. */
export const EXECUTOR_ROLES = [
  "CODING",
  "STRONG",
  "FAST",
  "RESEARCH",
  "MATH",
] as const satisfies readonly ModelRole[];

/**
 * The provider options for a run's executor: its roles on their own model
 * when the run has one (a gateway reference other than the pin), else none.
 */
export function executorRoleRefs(
  pinned: string,
  executor: unknown,
): { roleRefs?: Partial<Record<ModelRole, string>> } {
  if (typeof executor !== "string" || executor === pinned) return {};
  if (!isGatewayRef(executor)) return {};
  return {
    roleRefs: Object.fromEntries(
      EXECUTOR_ROLES.map((role) => [role, executor]),
    ),
  };
}

/**
 * A balance read within the last half hour says the service can pay. No
 * reading counts as no: a customer's run must not be the one that finds
 * out (an empty account refuses every call of the pair).
 */
function knownFunded(provider: string) {
  if (provider === "unorouter") return knownUnoRouterFunding() === true;
  if (provider === "openrouter") return knownOpenRouterFunding() === true;
  return false;
}

/**
 * Failing, as production measured it (a quarter of its calls or more) or
 * on this instance (two failures within the health window). Slowness alone
 * does not count: a planner that thinks longer is expected.
 */
function failing(ref: string, measured: ReadonlyMap<string, MeasuredStat>) {
  const stat = measured.get(ref);
  if (
    stat &&
    stat.calls >= MIN_MEASURED_CALLS &&
    stat.failed / stat.calls >= 0.25
  )
    return true;
  return modelPenalty(ref) >= 40;
}

function hybridModel(
  pool: readonly GatewayModel[],
  ids: readonly string[],
  measured: ReadonlyMap<string, MeasuredStat>,
) {
  for (const provider of HYBRID_PROVIDERS) {
    if (!knownFunded(provider)) continue;
    for (const id of ids) {
      const match = pool.find(
        (model) =>
          model.provider === provider &&
          !model.free &&
          (model.id === id || model.id.endsWith(`/${id}`)) &&
          !failing(model.ref, measured),
      );
      if (match) return match;
    }
  }
  return undefined;
}

/**
 * Code's planner and executor for a paid plan's run, or null when either
 * is not listed in the plan, its service's balance is not known to pay,
 * or it is failing: the run then gets one model, as before.
 */
export function codeHybrid(
  pool: readonly GatewayModel[],
  measured: ReadonlyMap<string, MeasuredStat>,
): { planner: GatewayModel; executor: GatewayModel } | null {
  const planner = hybridModel(pool, CODE_HYBRID.planners, measured);
  const executor = planner
    ? hybridModel(pool, CODE_HYBRID.executors, measured)
    : undefined;
  return planner && executor ? { planner, executor } : null;
}
