import type { BillingPlan } from "@/lib/billing/config";
import type { ModelRole } from "@/lib/models/provider";
import { unoRouterOnly } from "@/lib/env";
import { unoRouterMayCarry } from "@/lib/models/catalog";
import type { ModelAccess } from "./access";
import { automaticPick } from "./auto-pick";
import { MIN_MEASURED_CALLS, type MeasuredStat } from "./measured";
import { modelPenalty, publicModelId, type GatewayModel } from "./models";
import {
  knownOpenRouterFunding,
  knownUnoRouterFunding,
} from "./provider-credit";
import { isGatewayRef } from "./providers";

/**
 * Code's modes (owner's decisions 2026-12-08): several models in one run,
 * each role on the model best at it.
 *
 * - hybrid, every paid plan and their Auto: GPT-6 Astra analyses, plans and
 *   reviews; GPT-6.1 Sol carries out the steps.
 * - ultra, chosen in the picker on Ultra 100 and Ultra 200: Claude Fable
 *   5.2 and GPT-6.2 Astra plan and review in turn; the newest Claude Opus
 *   writes the code, Grok and GPT-6.1 Sol answer the other steps.
 *
 * A mode is offered and run only while each of its executors is listed for
 * the plan, on a service whose balance is known to pay, and not failing.
 * Otherwise Code runs as before. A planner that is missing does not end the
 * mode: the strongest model with credit plans and reviews in its place, as
 * Osirus Auto picks it (auto-pick.ts), and the picker then names none.
 *
 * The picker (owner's decision 2026-12-15) offers Auto and Osirus Standard,
 * plus Ultra on the plans that include it. Hybrid has no entry of its own:
 * it is what Auto runs on a paid plan.
 */

type Service = "unorouter" | "openrouter";

/** One model of a mode: named ids in order of preference, or a family's newest. */
type ModelPick = {
  ids?: readonly string[];
  /** A family's newest listed version (the first capture is the version). */
  newest?: RegExp;
  /**
   * Where it may run, preferred first: UnoRouter (cheaper) for models it
   * has a channel for that a customer's prompt may take, else OpenRouter
   * (with data_collection "deny").
   */
  services: readonly Service[];
};

const ASTRA_6: ModelPick = { ids: ["gpt-6-astra"], services: ["unorouter"] };
const SOL: ModelPick = {
  ids: ["gpt-6.1-sol", "gpt-6-sol"],
  services: ["unorouter"],
};
const FABLE: ModelPick = {
  ids: ["claude-fable-5.2"],
  services: ["unorouter", "openrouter"],
};
const ASTRA_62: ModelPick = {
  ids: ["gpt-6.2-astra"],
  services: ["unorouter", "openrouter"],
};
const OPUS: ModelPick = {
  // "5.6" on one service is "5-6" on another; a date is not a version.
  newest: /^(?:anthropic\/)?claude-opus-(\d{1,2}(?:[.-]\d{1,2})?)$/,
  services: ["unorouter", "openrouter"],
};
/** Sol for Ultra: on OpenRouter too, so the mode runs whole on it. */
const SOL_ANY: ModelPick = {
  ids: ["gpt-6.1-sol", "gpt-6-sol"],
  services: ["unorouter", "openrouter"],
};
const GROK: ModelPick = {
  ids: ["grok-4.7", "grok-4.6", "grok-4.5"],
  services: ["unorouter", "openrouter"],
};

type ModeSpec = {
  name: string;
  description: string;
  plans: readonly BillingPlan[];
  /** Has its own picker entry. False: reached through Auto only. */
  listed: boolean;
  /** Per role, the models answering in turn (one: that model alone). */
  roles: Record<ModelRole, readonly ModelPick[]>;
  /** The executors, in order: a failing executor hands its step to the next. */
  executors: readonly ModelPick[];
  /** What the picker says while another model plans than the named ones. */
  standIn: { name: string; description: string };
};

/** The roles another model may take while the named one is missing. */
const PLANNING: readonly ModelRole[] = ["THINKING", "VERIFY"];

export const CODE_MODES = {
  hybrid: {
    name: "Hybrid · Astra + Sol",
    description: "GPT-6 Astra plant und prüft, GPT-6.1 Sol führt aus",
    plans: ["pro", "developer", "ultra_100", "ultra_200"],
    listed: false,
    roles: {
      THINKING: [ASTRA_6],
      VERIFY: [ASTRA_6],
      CODING: [SOL],
      STRONG: [SOL],
      FAST: [SOL],
      RESEARCH: [SOL],
      MATH: [SOL],
    },
    executors: [SOL],
    standIn: {
      name: "Hybrid",
      description:
        "Das stärkste verfügbare Modell plant und prüft, GPT-6.1 Sol führt aus",
    },
  },
  ultra: {
    name: "Ultra · Fable, Astra, Opus, Grok, Sol",
    description:
      "Fable 5.2 und Astra 6.2 planen und prüfen, Opus schreibt den Code, Grok und Sol führen aus",
    plans: ["ultra_100", "ultra_200"],
    listed: true,
    roles: {
      // In turn: Fable drafts the first plan, Astra the next; the first
      // review of a stage goes to the model that did not draft its plan.
      THINKING: [FABLE, ASTRA_62],
      VERIFY: [ASTRA_62, FABLE],
      CODING: [OPUS],
      STRONG: [SOL_ANY],
      MATH: [SOL_ANY],
      FAST: [GROK],
      RESEARCH: [GROK],
    },
    executors: [SOL_ANY, OPUS, GROK],
    standIn: {
      name: "Ultra",
      description:
        "Die stärksten verfügbaren Modelle planen und prüfen, Opus schreibt den Code, Grok und Sol führen aus",
    },
  },
} as const satisfies Record<string, ModeSpec>;

export type CodeModeId = keyof typeof CODE_MODES;
const MODE_IDS = Object.keys(CODE_MODES) as CodeModeId[];
const ROLES = Object.keys(CODE_MODES.hybrid.roles) as ModelRole[];

/** A mode with its models: what a run and each of its stages carry. */
export type ResolvedCodeMode = {
  id: CodeModeId;
  /** The run's model (the first planner); the rest fall back to it last. */
  pin: string;
  roles: Partial<Record<ModelRole, string[]>>;
  fallbacks: Partial<Record<ModelRole, string[]>>;
};

/** The id the browser sees for a mode (an HMAC, like a model's). */
export function codeModePublicId(id: CodeModeId) {
  return publicModelId(`mode:${id}`);
}

/** The mode a public id names, or null. */
export function codeModeOfPublicId(value: string): CodeModeId | null {
  return MODE_IDS.find((id) => codeModePublicId(id) === value) ?? null;
}

/**
 * Whether the person's plan includes the mode: always for the owner and
 * while quotas are off, never without a plan (no subscription, free tier
 * off), whose calls the quota refuses anyway.
 */
function planIncludes(spec: ModeSpec, access: ModelAccess) {
  if (access.unlimited || access.quota === null) return true;
  const plan = access.quota.plan;
  return plan !== null && spec.plans.includes(plan);
}

/**
 * A balance read within the last half hour says the service can pay. No
 * reading counts as no: a customer's run must not be the one that finds
 * out (an empty account refuses every call of the mode).
 */
function knownFunded(service: Service) {
  if (service === "unorouter") {
    const funded = knownUnoRouterFunding();
    // The only source pays for everything or for nothing: unless its
    // balance reads empty (or a call was just refused, then its models are
    // not listed), it is asked.
    return unoRouterOnly() ? funded !== false : funded === true;
  }
  return knownOpenRouterFunding() === true;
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

function version(id: string, family: RegExp): number[] | null {
  const match = family.exec(id);
  return match ? match[1].split(/[.-]/).map(Number) : null;
}

function newer(a: number[], b: number[]) {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

function resolvePick(
  pick: ModelPick,
  pool: readonly GatewayModel[],
  measured: ReadonlyMap<string, MeasuredStat>,
) {
  for (const service of pick.services) {
    if (!knownFunded(service)) continue;
    const listed = pool.filter(
      (model) =>
        model.provider === service &&
        !model.free &&
        !failing(model.ref, measured),
    );
    for (const id of pick.ids ?? []) {
      const match = listed.find(
        (model) => model.id === id || model.id.endsWith(`/${id}`),
      );
      if (match) return match;
    }
    if (pick.newest) {
      let best: { model: GatewayModel; version: number[] } | null = null;
      for (const model of listed) {
        const found = version(model.id, pick.newest);
        if (found && (!best || newer(found, best.version)))
          best = { model, version: found };
      }
      if (best) return best.model;
    }
  }
  return undefined;
}

/**
 * The model that plans in a missing planner's place: Osirus Auto's pick
 * among the models that can be paid and are not failing.
 */
function standIn(
  pool: readonly GatewayModel[],
  measured: ReadonlyMap<string, MeasuredStat>,
  taken: ReadonlySet<string>,
) {
  return automaticPick(
    pool.filter((model) => {
      if (taken.has(model.ref) || failing(model.ref, measured)) return false;
      if (model.provider === "unorouter")
        return knownFunded("unorouter") && unoRouterMayCarry(model.id);
      return (
        model.provider !== "openrouter" ||
        model.free ||
        knownFunded("openrouter")
      );
    }),
    measured,
    { coding: true },
  );
}

/**
 * The mode's models for this plan, or null when the plan does not include
 * it or one of its executors is not available now.
 */
export function resolveCodeMode(
  id: CodeModeId,
  pool: readonly GatewayModel[],
  measured: ReadonlyMap<string, MeasuredStat>,
  access: ModelAccess,
): ResolvedCodeMode | null {
  return resolveWithNames(id, pool, measured, access)?.mode ?? null;
}

/** The same, and whether the models the mode is named after do the work. */
function resolveWithNames(
  id: CodeModeId,
  pool: readonly GatewayModel[],
  measured: ReadonlyMap<string, MeasuredStat>,
  access: ModelAccess,
): { mode: ResolvedCodeMode; asNamed: boolean } | null {
  const spec: ModeSpec = CODE_MODES[id];
  if (!planIncludes(spec, access)) return null;
  const chosen = new Map<ModelPick, string>();
  for (const pick of new Set([
    ...ROLES.filter((role) => !PLANNING.includes(role)).flatMap(
      (role) => spec.roles[role],
    ),
    ...spec.executors,
  ])) {
    const model = resolvePick(pick, pool, measured);
    if (!model) return null;
    chosen.set(pick, model.ref);
  }
  const planners = [...new Set(PLANNING.flatMap((role) => spec.roles[role]))];
  const taken = new Set<string>();
  for (const pick of planners) {
    const model = resolvePick(pick, pool, measured);
    if (!model) continue;
    chosen.set(pick, model.ref);
    taken.add(model.ref);
  }
  const missing = planners.filter((pick) => !chosen.has(pick));
  for (const pick of missing) {
    // A second planner is a second view: never the same model twice.
    const model = standIn(pool, measured, taken);
    if (!model) return null;
    chosen.set(pick, model.ref);
    taken.add(model.ref);
  }
  const refOf = (pick: ModelPick) => chosen.get(pick)!;
  const executors = spec.executors.map(refOf);
  const roles: Partial<Record<ModelRole, string[]>> = {};
  const fallbacks: Partial<Record<ModelRole, string[]>> = {};
  for (const role of ROLES) {
    const panel = [...new Set(spec.roles[role].map(refOf))];
    roles[role] = panel;
    const next = executors.filter((ref) => !panel.includes(ref));
    if (panel.some((ref) => executors.includes(ref)) && next.length)
      fallbacks[role] = next;
  }
  return {
    mode: { id, pin: roles.THINKING![0], roles, fallbacks },
    asNamed: missing.length === 0,
  };
}

/** The picker's entries for the listed modes this plan can run now. */
export function codeModeEntries(
  pool: readonly GatewayModel[],
  measured: ReadonlyMap<string, MeasuredStat>,
  access: ModelAccess,
) {
  return MODE_IDS.flatMap((id) => {
    const spec: ModeSpec = CODE_MODES[id];
    const resolved = spec.listed
      ? resolveWithNames(id, pool, measured, access)
      : null;
    if (!resolved) return [];
    const { name, description } = resolved.asNamed ? spec : spec.standIn;
    return [
      {
        id: codeModePublicId(id),
        name,
        description,
        tier: "top" as const,
        free: false,
        reasoning: true,
        contextLength: null,
        mode: true as const,
      },
    ];
  });
}

/**
 * Osirus Standard: one model for the whole run, the plan's strongest for
 * code (the same pick a run gets when no mode applies), never a mode's
 * team of models. Offered on every plan next to Auto.
 */
export function codeStandardPublicId() {
  return publicModelId("mode:standard");
}

export function isCodeStandard(value: string) {
  return value !== "" && value === codeStandardPublicId();
}

/** The picker's entry for Osirus Standard. */
export function codeStandardEntry(access: ModelAccess) {
  return {
    id: codeStandardPublicId(),
    name: "Osirus Standard",
    description: "Ein Modell für den ganzen Lauf",
    tier: "top" as const,
    free: access.freeOnly,
    reasoning: true,
    contextLength: null,
    mode: true as const,
  };
}

function refList(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const refs = value.filter(
    (ref): ref is string => typeof ref === "string" && isGatewayRef(ref),
  );
  return refs.length === value.length ? refs : null;
}

/**
 * The provider options for a stage's mode (stored as JSON with the run):
 * each role on its models, in turn, and the executors' fallbacks. A value
 * that is not a well-formed mode for this pin gives none: the stage then
 * runs on its pin alone, as before.
 */
export function codeModeProviderOptions(
  pinned: string,
  value: unknown,
): {
  roleRefs?: Partial<Record<ModelRole, readonly string[]>>;
  roleFallbacks?: Partial<Record<ModelRole, readonly string[]>>;
} {
  if (!value || typeof value !== "object") return {};
  const mode = value as Partial<Record<keyof ResolvedCodeMode, unknown>>;
  if (mode.pin !== pinned) return {};
  const roleRefs: Partial<Record<ModelRole, readonly string[]>> = {};
  const roleFallbacks: Partial<Record<ModelRole, readonly string[]>> = {};
  const roles = (mode.roles ?? {}) as Record<string, unknown>;
  const fallbacks = (mode.fallbacks ?? {}) as Record<string, unknown>;
  for (const role of ROLES) {
    const panel = refList(roles[role]);
    if (panel) roleRefs[role] = panel;
    const next = refList(fallbacks[role]);
    if (next) roleFallbacks[role] = next;
  }
  if (!Object.keys(roleRefs).length) return {};
  return {
    roleRefs,
    ...(Object.keys(roleFallbacks).length ? { roleFallbacks } : {}),
  };
}
