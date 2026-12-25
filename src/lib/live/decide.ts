import "server-only";
import { randomBytes } from "node:crypto";
import { visionCandidates } from "../attachments/vision";
import type { ProductIdentity } from "../auth/bootstrap";
import { QuotaError } from "../billing/enforce";
import { ownKeyErrorMessage } from "../byok/messages";
import { ownKeyModels, ownProviderSpecs } from "../byok/store";
import { modelAllowed, type ModelAccess } from "../gateway/access";
import { completeBot } from "../gateway/bot-request";
import {
  freePlanPaid,
  hideModel,
  listGatewayModels,
  modelPenalty,
  verifiedBackup,
  verifiedLead,
  type GatewayModel,
} from "../gateway/models";
import {
  isOwnProviderId,
  withOwnProviders,
  type ProviderSpec,
} from "../gateway/providers";
import { FALLBACK_CODES, failsWholeService, tierOf } from "../gateway/routing";
import {
  completeGateway,
  type GatewayMessage,
  type StreamOptions,
} from "../gateway/stream";
import { jsonObjectCandidates } from "../gateway/json";
import { JSON_REPAIR, readStructured } from "../gateway/structured";
import {
  callCostUsd,
  estimateTokens,
  recordGatewayCall,
} from "../gateway/usage";
import { misfit, stepSchema, type Step } from "./action";
import { briefing, type Briefing } from "./prompt";

// One decision of the model: which single step comes next.

/** What one step reads and writes, for choosing a model a session can pay. */
const TYPICAL = { inputTokens: 4_500, outputTokens: 120 };
/** A session on the plan's budget must last this many steps. */
const STEPS_IN_BUDGET = 25;
/** Models of the plan given time for one step. */
const TURNS = 4;
/** A refusal comes back within this and takes no model's turn. */
const REFUSED_WITHIN_MS = 3_000;

export type LiveModels = {
  own: ProviderSpec[];
  models: GatewayModel[];
  /** The plan's budget is used up: only an own key can go on. */
  spent: boolean;
};

/** Slow or dear for what a single step needs. */
const HEAVY = /opus|astra|fable|(^|[-_.])pro([-_.]|$)|ultra|thinking|deep/i;
const version = (id: string) =>
  Number(id.match(/\d+(?:[.-]\d{1,2}(?!\d))?/)?.[0].replace("-", ".") ?? 0);

/**
 * The models that see a picture, best for this work first: a strong one that
 * answers quickly before a stronger one that thinks long, small ones last.
 */
export function forLooking(models: readonly GatewayModel[]) {
  const weight = (model: GatewayModel) =>
    modelPenalty(model.ref) +
    (tierOf(model) === "fast" ? 40 : 0) +
    (HEAVY.test(model.id) ? 15 : 0);
  return visionCandidates(models, () => true, models.length).sort(
    (a, b) =>
      weight(a) - weight(b) ||
      a.rank - b.rank ||
      version(b.id) - version(a.id) ||
      a.ref.localeCompare(b.ref),
  );
}

/**
 * Who may decide in this session: the person's own keys first (paid plans),
 * then the plan's models that a whole session can pay.
 */
export async function liveModels(
  identity: ProductIdentity,
  access: ModelAccess,
  maxCostUsd: number,
): Promise<LiveModels> {
  const own = access.freeOnly
    ? []
    : await ownProviderSpecs(identity).catch(() => []);
  const [ownModels, listing] = await Promise.all([
    own.length ? ownKeyModels(identity, own).catch(() => []) : [],
    listGatewayModels(),
  ]);
  const covered = !access.quota || access.quota.allowed;
  const allowed = covered
    ? visionCandidates(
        listing.models,
        (model) => modelAllowed(model, access),
        listing.models.length,
      ).filter(
        (model) => callCostUsd(model, TYPICAL) * STEPS_IN_BUDGET <= maxCostUsd,
      )
    : [];
  const models = [
    ...forLooking(ownModels).slice(0, 2),
    ...freePlanPaid(allowed),
    ...verifiedLead(allowed, "top"),
    ...verifiedBackup(allowed),
    ...forLooking(allowed),
  ];
  return {
    own,
    spent: !covered,
    models: models.filter(
      (model, at) => models.findIndex((m) => m.ref === model.ref) === at,
    ),
  };
}

export type Decision =
  /** refused: the person's own key did not answer, so the plan pays. */
  | { ok: true; step: Step; costUsd: number; refused: string | null }
  /** message: for the person, when it is theirs to solve. */
  | {
      ok: false;
      code: "quota" | "unavailable";
      message: string | null;
      costUsd: number;
    };

const codeOf = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "provider_error";
};

const size = (messages: readonly GatewayMessage[]) =>
  messages.reduce(
    (sum, { content }) =>
      sum +
      (typeof content === "string"
        ? content.length
        : content.reduce(
            // A picture counts as what it costs to look at, not as its bytes.
            (all, part) =>
              all + (part.type === "text" ? part.text.length : 4_000),
            0,
          )),
    0,
  );

/**
 * The one step of an answer. Two different ones are none: the other may be a
 * step a page has written for the model to repeat.
 */
function readStep(text: string, validate: (value: unknown) => Step) {
  const read = readStructured(text, validate);
  if (!read.ok) return read;
  const steps = new Set<string>();
  for (const candidate of jsonObjectCandidates(text)) {
    try {
      steps.add(JSON.stringify(validate(candidate)));
    } catch {
      // Not a step at all.
    }
  }
  return steps.size > 1
    ? {
        ok: false as const,
        error: new Error("more than one step"),
        repair: JSON_REPAIR,
      }
    : read;
}

export type Decide = (
  input: Briefing,
  signal: AbortSignal,
) => Promise<Decision>;

export function decider(
  identity: ProductIdentity,
  available: Promise<LiveModels>,
  call: {
    plan: (options: StreamOptions) => ReturnType<typeof completeBot>;
    own: (options: StreamOptions) => ReturnType<typeof completeGateway>;
  } = {
    plan: (options) => completeBot(identity.userId, options),
    own: completeGateway,
  },
): Decide {
  /** Models that gave nothing usable in this stream: not asked again. */
  const useless = new Set<string>();
  const skipped = new Set<string>();

  return async (input, signal) => {
    const { own, models, spent } = await available;
    if (!models.length && spent)
      return { ok: false, code: "quota", message: null, costUsd: 0 };
    let costUsd = 0;
    let last = "unavailable";
    let refused: string | null = null;
    let turns = 0;
    /** What each model said no with: for the log, never for the screen. */
    const tried: { ref: string; code: string; ms: number }[] = [];
    const mark = randomBytes(6).toString("hex");
    const messages = briefing(input, mark, new Date());
    const validate = (value: unknown) => {
      const step = stepSchema.parse(value);
      const problem = misfit(step, input.page);
      if (problem) throw new Error(problem);
      return step;
    };

    for (const model of models) {
      if (useless.has(model.ref) || skipped.has(model.provider)) continue;
      if (turns >= TURNS) break;
      const begun = Date.now();
      const mine = isOwnProviderId(model.provider);
      const ask = async (turns: GatewayMessage[]) => {
        signal.throwIfAborted();
        const started = Date.now();
        const options: StreamOptions = {
          ref: model.ref,
          messages: turns,
          // A model that thinks first counts its thoughts as answer.
          maxTokens: model.reasoning ? 4_000 : 900,
          firstByteTimeoutMs: 12_000,
          maxAttemptMs: 25_000,
          signal,
        };
        const answer = await withOwnProviders(own, () =>
          mine ? call.own(options) : call.plan(options),
        );
        const usage = {
          ...answer.usage,
          inputTokens: answer.usage.inputTokens ?? Math.ceil(size(turns) / 4),
          outputTokens:
            answer.usage.outputTokens ?? estimateTokens(answer.text),
        };
        if (!mine) costUsd += callCostUsd(model, usage);
        await recordGatewayCall({
          identity,
          model,
          surface: "live",
          sessionId: null,
          status: "completed",
          usage,
          latencyMs: Date.now() - started,
        }).catch(() => undefined);
        return answer.text;
      };
      try {
        const text = await ask(messages);
        let read = readStep(text, validate);
        if (!read.ok) {
          read = readStep(
            await ask([
              ...messages,
              { role: "assistant", content: text.slice(0, 2_000) || "-" },
              { role: "user", content: read.repair },
            ]),
            validate,
          );
        }
        if (read.ok)
          return {
            ok: true,
            step: read.value,
            costUsd,
            refused: mine ? null : refused,
          };
        useless.add(model.ref);
        last = "unusable";
        turns += 1;
        tried.push({ ref: model.ref, code: last, ms: Date.now() - begun });
      } catch (error) {
        if (signal.aborted) throw error;
        if (error instanceof QuotaError)
          return { ok: false, code: "quota", message: null, costUsd };
        last = codeOf(error);
        const ms = Date.now() - begun;
        tried.push({ ref: model.ref, code: last, ms });
        // A free model answers once a minute for all accounts together: its
        // quick no must not end the step while others could still answer.
        if (ms > REFUSED_WITHIN_MS) turns += 1;
        if (mine) refused ??= ownKeyErrorMessage(last);
        if (last === "model_not_configured") hideModel(model.ref);
        if (failsWholeService(last, model.ref)) skipped.add(model.provider);
        useless.add(model.ref);
        if (!FALLBACK_CODES.has(last)) break;
      }
    }
    console.warn(
      JSON.stringify({ event: "live.decide", outcome: last, tried }),
    );
    // The next try, asked for by the person, starts with every model again.
    useless.clear();
    skipped.clear();
    return { ok: false, code: "unavailable", message: refused, costUsd };
  };
}
