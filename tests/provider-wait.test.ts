import { describe, expect, it } from "vitest";
import {
  providerWait,
  readProviderWait,
  waitLine,
  waitsForProvider,
  type ProviderWait,
} from "@/lib/runtime/provider-wait";

// While the model provider refuses, a run waits. It used to look dead: the
// page said nothing, every wait cost a step and an attempt, and a provider
// that was down for an hour ended the run at its attempt limit.

function refused(code = "rate_limited", retryAfterSeconds = 60) {
  return {
    kind: "BLOCKED" as const,
    reason: `provider_${code}`,
    retryAfterSeconds,
  };
}

/** The waits of a provider that refuses `times` times in a row. */
function waits(times: number, retryAfterSeconds = 60) {
  let before: ProviderWait | null = null;
  return Array.from({ length: times }, () => {
    const next = providerWait(refused(undefined, retryAfterSeconds), before);
    before = next.wait;
    return next;
  });
}

const secondsOf = (step: ReturnType<typeof providerWait>) =>
  step.outcome.kind === "BLOCKED" ? step.outcome.retryAfterSeconds : null;

describe("a run the model provider refuses", () => {
  it("waits longer with every refusal, up to a quarter of an hour", () => {
    expect(waits(7).map(secondsOf)).toEqual([60, 120, 240, 480, 900, 900, 900]);
  });

  it("never waits less than the provider asked for", () => {
    expect(waits(2, 3 * 60 * 60).map(secondsOf)).toEqual([10_800, 10_800]);
  });

  it("starts over once the provider refuses for another reason", () => {
    const before = { reason: "provider_rate_limited", count: 5 };

    const { wait, outcome } = providerWait(refused("timeout"), before);

    expect(wait).toEqual({ reason: "provider_timeout", count: 1 });
    expect(outcome).toMatchObject({ retryAfterSeconds: 60 });
  });

  it("says so at the start and at each long wait, not every minute", () => {
    expect(waits(6).map((step) => step.line !== null)).toEqual([
      true,
      false,
      false,
      true,
      true,
      true,
    ]);
  });

  it("ends after about a day of refusals, with the provider as its reason", () => {
    const last = waits(101).at(-1)!;

    expect(last.outcome).toMatchObject({
      kind: "FAILED",
      failureClass: "provider_rate_limited",
      retryable: false,
    });
  });
});

describe("what the person reads meanwhile", () => {
  it("names the cause and when the run goes on", () => {
    expect([
      waitLine("provider_rate_limited", 60),
      waitLine("provider_provider_unavailable", 900),
      waitLine("provider_quota_exhausted", 3 * 60 * 60),
    ]).toEqual([
      "Der Modellanbieter ist ausgelastet. Der Lauf wartet und geht in etwa einer Minute von selbst weiter.",
      "Der Modellanbieter antwortet gerade nicht. Der Lauf wartet und versucht es in etwa 15 Minuten noch einmal.",
      "Dein Kontingent ist aufgebraucht. Der Lauf wartet und prüft es in etwa 3 Stunden wieder.",
    ]);
  });
});

describe("the state of a wait", () => {
  it("is taken from a checkpoint only when it is whole", () => {
    expect(readProviderWait({ reason: "provider_timeout", count: 2 })).toEqual({
      reason: "provider_timeout",
      count: 2,
    });
    expect(readProviderWait({ reason: "provider_timeout" })).toBeNull();
    expect(readProviderWait(undefined)).toBeNull();
  });

  it("is only for the provider, not for a workspace that is not ready", () => {
    expect(waitsForProvider(refused())).toBe(true);
    expect(
      waitsForProvider({
        kind: "BLOCKED",
        reason: "workspace_busy",
        retryAfterSeconds: 20,
      }),
    ).toBe(false);
  });
});
