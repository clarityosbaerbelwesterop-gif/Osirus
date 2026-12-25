import { unoRouterOnly } from "@/lib/env";
import { CATALOG_MODELS, unoRouterMayCarry } from "@/lib/models/catalog";
import {
  formatModelRef,
  isOwnProviderId,
  parseModelRef,
  type ProviderId,
} from "./providers";

// Every model from UnoRouter (owner's decision 2026-12-23), switched on with
// OSIRUS_MODEL_SOURCE=unorouter once the funded key is in place. Bots,
// threads and runs saved before that name models of other services; they go
// on with the same model on UnoRouter, or the nearest one there.

/**
 * The models that lead a paid plan's answers, and every class while
 * UnoRouter is the only source, best value first: strong models whose price
 * leaves a plan plenty of answers, then the dearer ones. All on channels
 * that keep nothing of a prompt.
 */
export const UNOROUTER_TOP = [
  "claude-sonnet-5-6",
  "gpt-6.1-sol",
  "claude-opus-5-6",
  "grok-4.7",
  "gpt-6-astra",
  "gemini-4-hydrogen",
  "claude-fable-5.2",
] as const;

/** Quick answers, and what the free plan runs on. */
export const UNOROUTER_FAST = ["gpt-5.6-luna"] as const;

const FREE_SERVICES: ReadonlySet<ProviderId> = new Set([
  "nvidia",
  "groq",
  "cerebras",
]);

/** "anthropic/claude-sonnet-5.6" and "claude-sonnet-5-6" are one model. */
const plain = (id: string) =>
  (id.split("/").pop() ?? id)
    .toLowerCase()
    .replace(/:free$/, "")
    .replace(/[._]/g, "-");

const uno = (model: string) => formatModelRef({ provider: "unorouter", model });

/**
 * A saved model reference as it runs today. Unchanged unless UnoRouter is
 * the only source; a person's own key is never replaced.
 */
export function currentRef(ref: string): string {
  if (!unoRouterOnly()) return ref;
  const parsed = parseModelRef(ref);
  if (parsed && isOwnProviderId(parsed.provider)) return ref;
  const id = parsed ? parsed.model : ref.trim();
  if (parsed?.provider === "unorouter" && unoRouterMayCarry(id)) return ref;
  const wanted = plain(id);
  const same = CATALOG_MODELS.find(
    (model) =>
      model.online && unoRouterMayCarry(model.id) && plain(model.id) === wanted,
  );
  if (same) return uno(same.id);
  const cheap =
    !parsed || /:free$/i.test(id) || FREE_SERVICES.has(parsed.provider);
  return uno(cheap ? UNOROUTER_FAST[0] : UNOROUTER_TOP[1]);
}
