import { afterEach, describe, expect, it } from "vitest";
import {
  dailyLimitText,
  escalatedWaitMs,
  parseDuration,
  parseReset,
  readLimitWindows,
  refusalSpentGroup,
  reportedWaitMs,
  sharedLimitGroup,
  spentForMs,
  untilUtcMidnight,
} from "@/lib/gateway/limits";
import {
  coolingDown,
  noteLimits,
  noteModelResult,
  noteRateLimit,
  resetGatewayModelCache,
} from "@/lib/gateway/models";
import { rateLimitWaitMs } from "@/lib/models/unorouter";

// The rate-limit ledger: what services report about their limits, read from
// their answers, so routing waits a spent limit out instead of asking again
// and collecting a refusal on every request.

const NOW = Date.UTC(2026, 11, 15, 18, 0, 0);

afterEach(() => resetGatewayModelCache());

describe("durations and resets as services write them", () => {
  it("reads Go-style durations, milliseconds and plain seconds", () => {
    expect(parseDuration("2m59.56s")).toBe(179_560);
    expect(parseDuration("7.66s")).toBe(7_660);
    expect(parseDuration("120ms")).toBe(120);
    expect(parseDuration("1h2m3s")).toBe(3_723_000);
    expect(parseDuration("30")).toBe(30_000);
    expect(parseDuration("0.5")).toBe(500);
  });

  it("refuses text that is not a duration", () => {
    expect(parseDuration("5 minutes")).toBeUndefined();
    expect(parseDuration("soon")).toBeUndefined();
    expect(parseDuration("")).toBeUndefined();
    expect(parseDuration(null)).toBeUndefined();
  });

  it("reads a reset given as a moment in milliseconds or seconds", () => {
    expect(parseReset(String(NOW + 90_000), NOW)).toBe(90_000);
    expect(parseReset(String((NOW + 90_000) / 1000), NOW)).toBe(90_000);
    expect(parseReset("3600.5", NOW)).toBe(3_600_500);
    expect(parseReset(String(NOW - 5_000), NOW)).toBe(0);
  });
});

describe("limit windows in an answer's headers", () => {
  it("reads Groq's daily request window and per-minute token window", () => {
    const headers = new Headers({
      "x-ratelimit-limit-requests": "1000",
      "x-ratelimit-remaining-requests": "0",
      "x-ratelimit-reset-requests": "2h30m0s",
      "x-ratelimit-remaining-tokens": "11800",
      "x-ratelimit-reset-tokens": "1.2s",
    });
    const windows = readLimitWindows(headers, NOW);
    expect(windows).toEqual([
      { kind: "requests", remaining: 0, resetMs: 9_000_000, daily: true },
      { kind: "tokens", remaining: 11_800, resetMs: 1_200, daily: false },
    ]);
    expect(spentForMs(windows)).toBe(9_000_000);
  });

  it("reads Cerebras's windows named by their length", () => {
    const headers = new Headers({
      "x-ratelimit-remaining-requests-day": "14399",
      "x-ratelimit-reset-requests-day": "33011.4",
      "x-ratelimit-remaining-tokens-minute": "312",
      "x-ratelimit-reset-tokens-minute": "11.38",
    });
    const windows = readLimitWindows(headers, NOW);
    expect(windows.map((window) => window.daily)).toEqual([true, false]);
    // A token window below the floor is spent until its reset.
    expect(spentForMs(windows)).toBe(11_380);
  });

  it("finds nothing spent while every window has room", () => {
    const headers = new Headers({
      "x-ratelimit-remaining-requests": "12",
      "x-ratelimit-remaining-tokens": "50000",
    });
    expect(spentForMs(readLimitWindows(headers, NOW))).toBeUndefined();
    expect(spentForMs(readLimitWindows(new Headers(), NOW))).toBeUndefined();
  });

  it("waits a minute for a spent window that names no reset, a day at most", () => {
    expect(spentForMs([{ kind: "requests", remaining: 0, daily: false }])).toBe(
      60_000,
    );
    expect(
      spentForMs([
        { kind: "requests", remaining: 0, resetMs: 9e9, daily: true },
      ]),
    ).toBe(24 * 60 * 60 * 1000);
  });
});

describe("the wait a refusal asks for", () => {
  it("takes Retry-After in seconds, as a date, or in milliseconds", () => {
    expect(reportedWaitMs(new Headers({ "retry-after": "38" }), NOW)).toBe(
      38_000,
    );
    const date = new Date(NOW + 120_000).toUTCString();
    expect(reportedWaitMs(new Headers({ "retry-after": date }), NOW)).toBe(
      120_000,
    );
    expect(reportedWaitMs(new Headers({ "retry-after-ms": "1500" }), NOW)).toBe(
      1_500,
    );
  });

  it("falls back to the reset of the window the refusal spent", () => {
    const headers = new Headers({
      "x-ratelimit-limit": "50",
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": String(NOW + 6 * 60 * 60 * 1000),
    });
    expect(reportedWaitMs(headers, NOW)).toBe(6 * 60 * 60 * 1000);
  });

  it("is what a 429 without Retry-After now waits (it waited 30 s before)", () => {
    const headers = new Headers({
      "x-ratelimit-remaining-requests": "0",
      "x-ratelimit-reset-requests": "20m",
    });
    expect(rateLimitWaitMs(headers, "Rate limit reached")).toBe(1_200_000);
    expect(rateLimitWaitMs(new Headers(), "retry in 12s")).toBe(12_000);
  });

  it("recognises a spent daily allowance by its wording", () => {
    expect(
      dailyLimitText(
        "Rate limit exceeded: free-models-per-day. Add 10 credits",
      ),
    ).toBe(true);
    expect(
      dailyLimitText("Limit 1000, Used 1000, on requests per day (RPD)"),
    ).toBe(true);
    expect(dailyLimitText("tokens per minute (TPM): Limit 6000")).toBe(false);
  });

  it("knows UTC midnight", () => {
    expect(untilUtcMidnight(NOW)).toBe(6 * 60 * 60 * 1000);
  });

  it("doubles the wait for each refusal in a row, ten minutes at most", () => {
    expect(
      [0, 1, 2, 3, 4, 5].map((strikes) => escalatedWaitMs(30_000, strikes)),
    ).toEqual([30_000, 60_000, 120_000, 240_000, 480_000, 600_000]);
  });

  it("groups OpenRouter's free models, whose allowance is per account", () => {
    expect(sharedLimitGroup("openrouter:deepseek/deepseek-v4:free")).toBe(
      "openrouter:#free",
    );
    expect(sharedLimitGroup("openrouter:deepseek/deepseek-v4")).toBeUndefined();
    expect(sharedLimitGroup("unorouter:gpt-6:free")).toBeUndefined();
    expect(
      refusalSpentGroup(
        "openrouter:qwen/qwen3-coder:free",
        "Rate limit exceeded: free-models-per-min.",
      ),
    ).toBe(true);
    expect(
      refusalSpentGroup(
        "openrouter:qwen/qwen3-coder:free",
        "qwen3-coder is temporarily rate-limited upstream",
      ),
    ).toBe(false);
  });
});

describe("cooling a model down", () => {
  const MODEL = "groq:moonshotai/kimi-k2-instruct";

  it("doubles the wait of refusals that name none, until an answer", () => {
    noteRateLimit(MODEL, undefined, NOW, "Rate limit reached");
    expect(coolingDown(MODEL, NOW + 29_000)).toBe(true);
    expect(coolingDown(MODEL, NOW + 31_000)).toBe(false);

    noteRateLimit(MODEL, undefined, NOW + 31_000, "Rate limit reached");
    expect(coolingDown(MODEL, NOW + 31_000 + 59_000)).toBe(true);
    expect(coolingDown(MODEL, NOW + 31_000 + 61_000)).toBe(false);

    noteModelResult(MODEL, { ok: true, firstTokenMs: 400 }, NOW + 100_000);
    noteRateLimit(MODEL, undefined, NOW + 100_000, "Rate limit reached");
    expect(coolingDown(MODEL, NOW + 100_000 + 31_000)).toBe(false);
  });

  it("keeps a spent daily allowance cooling until UTC midnight", () => {
    noteRateLimit(
      MODEL,
      undefined,
      NOW,
      "Rate limit reached on requests per day (RPD): Limit 1000, Used 1000",
    );
    expect(coolingDown(MODEL, NOW + 5 * 60 * 60 * 1000)).toBe(true);
    expect(coolingDown(MODEL, NOW + 6 * 60 * 60 * 1000 + 1)).toBe(false);
  });

  it("honours a reported wait longer than ten minutes (it was cut to ten)", () => {
    noteRateLimit(MODEL, 2 * 60 * 60 * 1000, NOW, "");
    expect(coolingDown(MODEL, NOW + 60 * 60 * 1000)).toBe(true);
  });

  it("cools every free OpenRouter model when the account's free allowance is spent", () => {
    noteRateLimit(
      "openrouter:qwen/qwen3-coder:free",
      undefined,
      NOW,
      "Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day",
    );
    expect(
      coolingDown("openrouter:deepseek/deepseek-v4:free", NOW + 1_000),
    ).toBe(true);
    expect(coolingDown("openrouter:deepseek/deepseek-v4", NOW + 1_000)).toBe(
      false,
    );
    expect(coolingDown("unorouter:gpt-6:free", NOW + 1_000)).toBe(false);
  });

  it("cools a model whose successful answer spent its window, before any refusal", () => {
    noteLimits(
      MODEL,
      new Headers({
        "x-ratelimit-remaining-requests": "0",
        "x-ratelimit-reset-requests": "3m",
      }),
      NOW,
    );
    expect(coolingDown(MODEL, NOW + 170_000)).toBe(true);
    expect(coolingDown(MODEL, NOW + 181_000)).toBe(false);
  });

  it("leaves a model with room in its windows ready", () => {
    noteLimits(
      MODEL,
      new Headers({ "x-ratelimit-remaining-requests": "999" }),
      NOW,
    );
    expect(coolingDown(MODEL, NOW + 1)).toBe(false);
  });
});
