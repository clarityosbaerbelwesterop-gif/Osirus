import { BILLING_CONFIG } from "@/lib/billing/config";
import { ProviderError } from "@/lib/models/unorouter";
import { providerRefusalOf } from "@/lib/models/provider";
import type {
  ModelProvider,
  ModelRole,
  ModelStreamEvent,
  Sampling,
  Usage,
} from "@/lib/models/provider";
import { callCostUsd } from "./cost";
import {
  describeModelRef,
  hideModel,
  listGatewayModels,
  coolingDown,
  modelPenalty,
  noteModelResult,
  resolveGatewayModel,
  verifiedBackup,
  type GatewayModel,
} from "./models";
import { unoRouterOnly } from "@/lib/env";
import { currentRef } from "./model-source";
import { isOwnProviderId, parseModelRef } from "./providers";
import {
  candidatesFor,
  FALLBACK_CODES,
  failsWholeService,
  tierOf,
} from "./routing";
import { structuredWithRepair } from "./structured";
import {
  completeGateway,
  streamGateway,
  type GatewayMessage,
  type GatewayUsage,
} from "./stream";

// The runtime's ModelProvider on top of the gateway: one gateway model for
// every role (or one per role), so agent tasks and Code can run on any
// model a configured key can call.

/** Usage with the cost the person is charged (same rule as the chat). */
function toUsage(
  usage: GatewayUsage,
  model: GatewayModel | null,
  ref: string,
): Usage {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    // A person's own key (bring your own key): their provider bills them,
    // so nothing counts against their Osirus quota (as gateway/usage.ts).
    cost: isOwnProviderId(serviceOf(ref))
      ? 0
      : model
        ? callCostUsd(model, usage)
        : usage.costUsd,
  };
}

function codeOf(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : "provider_error";
}

/** The service behind a reference ("openrouter" for "openrouter:x/y"). */
function serviceOf(ref: string) {
  return parseModelRef(ref)?.provider ?? ref;
}

function asMessages(messages: unknown[]): GatewayMessage[] {
  return messages.filter(
    (message): message is GatewayMessage =>
      Boolean(message) &&
      typeof message === "object" &&
      typeof (message as GatewayMessage).role === "string",
  );
}

/**
 * The error that ends a chain in which no model answered. The last model's
 * own refusal (behind a plan, gone: permanent for that model) says nothing
 * about the request when an earlier model was only busy: then the run is
 * worth trying again later, not failed for good. Production 2026-11-25: a
 * free-plan run failed "model_not_configured" while the free models before
 * the last one were rate limited.
 */
function chainError(failures: unknown[]) {
  return (
    failures.find((error) => providerRefusalOf(error)?.transient) ??
    failures.at(-1)
  );
}

/**
 * A failed model attempt in a run (the chat logs its attempts itself).
 * Production 2026-11-25: free-plan runs ended "model_not_configured" and
 * nothing showed which models were tried. Model references only.
 */
function logAttempt(ref: string, code: string, index: number, total: number) {
  console.warn(
    JSON.stringify({
      event: "gateway.attempt_failed",
      ref,
      code,
      attempt: index + 1,
      of: total,
    }),
  );
}

/**
 * One answer from a model the platform picked, at most. Live 2026-12-07: a
 * model streamed for 3 min 45 s without finishing one agent decision. A
 * healthy model decides in seconds; the slowest one people choose (Kimi
 * K3.1 Pro) took 36 s on average, 57 s at most.
 */
export const AUTO_ATTEMPT_BUDGET_MS = 120_000;
/**
 * How long a free model the platform picked may take to its first word while
 * others wait behind it. Production 2026-12-25: a cloud agent stood still for
 * up to two and a half minutes until a free model was given up.
 */
export const FREE_SILENCE_MS = 45_000;

type ProviderOptions = {
  /** Gateway reference used for every role without its own entry. */
  ref: string;
  /**
   * A role's own model, or its models answering in turn (Code's modes,
   * code-modes.ts): each call goes to the next, the others back it up.
   */
  roleRefs?: Partial<Record<ModelRole, string | readonly string[]>>;
  /** Tried after a role's own models, before the run's model. */
  roleFallbacks?: Partial<Record<ModelRole, readonly string[]>>;
  /** Tried in order when the model fails before producing output. */
  fallbackRefs?: string[];
  /** Without fallbackRefs: fall back to listed models of the same class. */
  autoFallback?: boolean;
  /**
   * The platform picked the model (the person chose none): every call
   * asks the models that have not failed lately first, so a model that
   * times out is not waited for again on each step of a long run. A
   * model the person chose keeps going first.
   */
  routeByHealth?: boolean;
  /**
   * How long one model may take for one answer before the next model is
   * asked. Default: AUTO_ATTEMPT_BUDGET_MS with routeByHealth, else none
   * (a model the person chose is waited for).
   */
  attemptBudgetMs?: number;
  /** For tests: FREE_SILENCE_MS in short. */
  freeSilenceMs?: number;
  fetchImpl?: typeof fetch;
};

export class GatewayProvider implements ModelProvider {
  private readonly controllers = new Map<string, AbortController>();

  private readonly options: ProviderOptions;

  constructor(options: ProviderOptions) {
    // A run saved before a change of source goes on with today's models.
    const today = (refs: string | readonly string[]) =>
      typeof refs === "string" ? currentRef(refs) : refs.map(currentRef);
    const perRole = <T extends string | readonly string[]>(
      roles: Partial<Record<ModelRole, T>> | undefined,
    ) =>
      roles &&
      (Object.fromEntries(
        Object.entries(roles).map(([role, refs]) => [role, today(refs)]),
      ) as Partial<Record<ModelRole, T>>);
    this.options = {
      ...options,
      ref: currentRef(options.ref),
      roleRefs: perRole(options.roleRefs),
      roleFallbacks: perRole(options.roleFallbacks),
      fallbackRefs: options.fallbackRefs?.map(currentRef),
    };
    if (!parseModelRef(this.options.ref)) {
      throw new ProviderError(
        "Unknown model reference",
        "model_not_configured",
        400,
      );
    }
  }

  /** Calls each role has made: its models answer in turn. */
  private readonly turns = new Map<ModelRole, number>();

  private panel(role: ModelRole): readonly string[] {
    const refs = this.options.roleRefs?.[role];
    if (typeof refs === "string") return [refs];
    return refs?.length ? refs : [this.options.ref];
  }

  /** The model the role's next call goes to first. */
  modelId(role: ModelRole) {
    const panel = this.panel(role);
    return panel[(this.turns.get(role) ?? 0) % panel.length];
  }

  private readonly models = new Map<string, Promise<GatewayModel | null>>();

  /** The listed model behind a reference (prices), once per reference. */
  private model(ref: string) {
    let found = this.models.get(ref);
    if (!found) {
      found = resolveGatewayModel(ref, {
        fetchImpl: this.options.fetchImpl,
      }).catch(() => null);
      this.models.set(ref, found);
    }
    return found;
  }

  private fallbacks: Promise<string[]> | null = null;

  /**
   * The model for a role, then the fallbacks: the given ones, else (with
   * autoFallback) listed models that cost the same kind of money (a free pin
   * only falls back to free models): the ones the runtime sync measured
   * answering first, then the pin's class, three per service at most.
   */
  private async refsFor(role: ModelRole, advance = true) {
    const panel = this.panel(role);
    const primary = this.modelId(role);
    if (advance && panel.length > 1)
      this.turns.set(role, (this.turns.get(role) ?? 0) + 1);
    if (!this.options.fallbackRefs && this.options.autoFallback) {
      this.fallbacks ??= (async () => {
        // A model on the person's own key (bring your own key) answers on
        // that key alone: they chose the provider, so their prompts never
        // move to a shared model, and nothing counts against their quota.
        if (isOwnProviderId(serviceOf(this.options.ref))) return [];
        const listed = await this.model(this.options.ref);
        // A pin the list no longer has (hidden for an hour after a 404) still
        // gets fallbacks. Production 2026-11-25: such a pin got none, and
        // every run on it failed at once. Its price is unknown then, so it
        // falls back to free models only, never to paid ones. With UnoRouter
        // as the only source there are no free ones; a free person's pin is
        // still held to their plan's models below.
        const pinned = listed ?? describeModelRef(this.options.ref);
        if (!pinned) return [];
        const pinnedFree = listed ? listed.free : !unoRouterOnly();
        const { models } = await listGatewayModels({
          fetchImpl: this.options.fetchImpl,
        });
        // The free plan's own allowed ids are not free per call: a pin on
        // one falls back to free models or those ids, never to paid ones.
        const allowed = BILLING_CONFIG.freePlanLimits.allowedModels;
        const freePlanPin = !pinnedFree && allowed.includes(pinned.id);
        const pool = models.filter(
          (model) =>
            model.ref !== pinned.ref &&
            (freePlanPin
              ? model.free || allowed.includes(model.id)
              : model.free === pinnedFree),
        );
        // The free plan's small paid model leads runs that want the
        // strongest: its backup are the strongest free ones, not the small
        // ones of its class. Production 2026-12-26, without credit: a cloud
        // agent waited ten minutes on small models that never answered.
        const same = candidatesFor(pool, freePlanPin ? "top" : tierOf(pinned), {
          // Room for the ones that refuse at once.
          limit: freePlanPin ? 9 : 6,
          perProvider: freePlanPin ? 4 : 3,
          penalty: (ref) => modelPenalty(ref),
          waiting: (ref) => coolingDown(ref),
          lead: verifiedBackup(pool),
        }).map((model) => model.ref);
        if (pinnedFree || freePlanPin) return same;
        // A paid pin (a premium model picked in Code) whose service refuses
        // (a rejected key, no credit) still answers: free models last, at no
        // extra cost. Provider diagnostics 2026-11-25: Kunya, the premium
        // models' service, rejected its key with HTTP 401.
        const free = models.filter(
          (model) => model.free && model.ref !== pinned.ref,
        );
        return [
          ...same,
          ...candidatesFor(free, tierOf(pinned), {
            limit: 3,
            perProvider: 2,
            penalty: (ref) => modelPenalty(ref),
            waiting: (ref) => coolingDown(ref),
            lead: verifiedBackup(free),
          }).map((model) => model.ref),
        ];
      })().catch(() => []);
    }
    const extra = this.options.fallbackRefs ?? (await this.fallbacks) ?? [];
    // A role on models of its own (Code's modes) falls back to the role's
    // other models, then its fallbacks (the other executors), then the run's
    // model, then the shared fallbacks.
    const chain = [
      ...new Set([
        primary,
        ...panel,
        ...(this.options.roleFallbacks?.[role] ?? []),
        this.options.ref,
        ...extra,
      ]),
    ];
    if (!this.options.routeByHealth) return chain;
    // Live 2026-12-07: an automatic pick timed out on four calls in eight
    // minutes and each call waited a minute for it before asking a model
    // that answered. Recent failures on this instance order the chain;
    // equals keep the pick's order.
    const now = Date.now();
    return chain
      .map((ref, index) => ({ ref, index, penalty: modelPenalty(ref, now) }))
      .sort((a, b) => a.penalty - b.penalty || a.index - b.index)
      .map((entry) => entry.ref);
  }

  /** The role's chain as its next call would try it, without a turn. */
  async modelChain(role: ModelRole) {
    return this.refsFor(role, false);
  }

  servedModel() {
    return undefined;
  }

  private signalFor(requestId: string, outer?: AbortSignal) {
    const controller = new AbortController();
    this.controllers.set(requestId, controller);
    const forward = () => controller.abort(outer?.reason);
    if (outer?.aborted) forward();
    outer?.addEventListener("abort", forward, { once: true });
    return {
      signal: controller.signal,
      done: () => {
        outer?.removeEventListener("abort", forward);
        this.controllers.delete(requestId);
      },
    };
  }

  async *stream(input: {
    requestId: string;
    role: ModelRole;
    messages: unknown[];
    signal?: AbortSignal;
    sampling?: Sampling;
  }): AsyncIterable<ModelStreamEvent> {
    const { signal, done } = this.signalFor(input.requestId, input.signal);
    try {
      const refs = await this.refsFor(input.role);
      const skipped = new Set<string>();
      const failures: unknown[] = [];
      for (const [index, ref] of refs.entries()) {
        if (skipped.has(serviceOf(ref))) continue;
        let produced = false;
        try {
          for await (const event of streamGateway({
            ref,
            messages: asMessages(input.messages),
            signal,
            temperature: input.sampling?.temperature,
            topP: input.sampling?.topP,
            fetchImpl: this.options.fetchImpl,
          })) {
            // The runtime's stream carries answer text only; reasoning stays out.
            if (event.type === "text") {
              produced = true;
              yield { type: "delta", text: event.text };
            } else if (event.type === "usage")
              yield {
                type: "usage",
                usage: toUsage(event.usage, await this.model(ref), ref),
              };
          }
          return;
        } catch (error) {
          const code = codeOf(error);
          if (!signal.aborted)
            noteModelResult(ref, { ok: false, firstTokenMs: 0 });
          if (code === "model_not_configured") hideModel(ref);
          if (failsWholeService(code, ref)) skipped.add(serviceOf(ref));
          logAttempt(ref, code, index, refs.length);
          failures.push(error);
          const last = !refs
            .slice(index + 1)
            .some((next) => !skipped.has(serviceOf(next)));
          if (produced || signal.aborted || !FALLBACK_CODES.has(code))
            throw error;
          if (last) throw chainError(failures);
        }
      }
    } finally {
      done();
    }
  }

  async complete(input: {
    requestId: string;
    role: ModelRole;
    messages: unknown[];
    signal?: AbortSignal;
    sampling?: Sampling;
    /** Only these models, in this order (structured output's retries). */
    refs?: string[];
  }) {
    const { signal, done } = this.signalFor(input.requestId, input.signal);
    try {
      const refs = input.refs ?? (await this.refsFor(input.role));
      const skipped = new Set<string>();
      const failures: unknown[] = [];
      for (const [index, ref] of refs.entries()) {
        if (skipped.has(serviceOf(ref))) continue;
        try {
          const result = await completeGateway({
            ref,
            messages: asMessages(input.messages),
            signal,
            temperature: input.sampling?.temperature,
            topP: input.sampling?.topP,
            fetchImpl: this.options.fetchImpl,
            maxAttemptMs:
              this.options.attemptBudgetMs ??
              (this.options.routeByHealth ? AUTO_ATTEMPT_BUDGET_MS : undefined),
            firstWordTimeoutMs:
              this.options.routeByHealth &&
              index < refs.length - 1 &&
              (await this.model(ref))?.free
                ? (this.options.freeSilenceMs ?? FREE_SILENCE_MS)
                : undefined,
          });
          if (!result.text.trim()) {
            throw new ProviderError(
              "The model returned an empty answer",
              "empty_response",
              502,
              true,
            );
          }
          return {
            text: result.text,
            usage: toUsage(result.usage, await this.model(ref), ref),
            /** The model that answered. */
            ref,
          };
        } catch (error) {
          const code = codeOf(error);
          if (!signal.aborted)
            noteModelResult(ref, { ok: false, firstTokenMs: 0 });
          if (code === "model_not_configured") hideModel(ref);
          if (failsWholeService(code, ref)) skipped.add(serviceOf(ref));
          logAttempt(ref, code, index, refs.length);
          failures.push(error);
          const last = !refs
            .slice(index + 1)
            .some((next) => !skipped.has(serviceOf(next)));
          if (signal.aborted || !FALLBACK_CODES.has(code)) throw error;
          if (last) throw chainError(failures);
        }
      }
      throw failures.length
        ? chainError(failures)
        : new ProviderError("No model answered", "provider_error");
    } finally {
      done();
    }
  }

  /**
   * Structured output (see ./structured): every object in the reply is
   * tried; a bad reply gets one repair turn on the same model, then one fresh
   * attempt on the next candidate model.
   */
  async structured<T>(input: {
    requestId: string;
    role: ModelRole;
    messages: unknown[];
    validate: (value: unknown) => T;
    signal?: AbortSignal;
    sampling?: Sampling;
  }) {
    const refs = await this.refsFor(input.role);
    let answered: string | undefined;
    return structuredWithRepair({
      requestId: input.requestId,
      messages: input.messages,
      validate: input.validate,
      signal: input.signal,
      onUnusable: () => {
        if (answered) noteModelResult(answered, { ok: false, firstTokenMs: 0 });
      },
      call: async (messages, requestId, attempt) => {
        const pool =
          attempt === 0
            ? refs
            : attempt === 1
              ? answered
                ? [answered]
                : refs
              : refs.slice(answered ? refs.indexOf(answered) + 1 : 1);
        if (!pool.length) return null;
        const result = await this.complete({
          ...input,
          messages,
          requestId,
          refs: pool,
        });
        if (attempt === 0) answered = result.ref;
        return result;
      },
    });
  }

  async capabilities() {
    return {
      streaming: true,
      cancellation: true,
      gateway: true,
      model: this.options.ref,
    };
  }

  async healthCheck() {
    return true;
  }

  async cancel(id: string) {
    this.controllers
      .get(id)
      ?.abort(new DOMException("Cancelled", "AbortError"));
  }

  normalizeUsage(raw: unknown): Usage {
    if (!raw || typeof raw !== "object") return {};
    const usage = raw as Record<string, unknown>;
    const n = (value: unknown) =>
      typeof value === "number" && Number.isFinite(value) ? value : undefined;
    return {
      inputTokens: n(usage.prompt_tokens) ?? n(usage.inputTokens),
      outputTokens: n(usage.completion_tokens) ?? n(usage.outputTokens),
      cost: n(usage.cost) ?? n(usage.costUsd),
    };
  }

  normalizeError(error: unknown): Error {
    if (error instanceof Error) return error;
    return new ProviderError(String(error), "provider_error");
  }
}
