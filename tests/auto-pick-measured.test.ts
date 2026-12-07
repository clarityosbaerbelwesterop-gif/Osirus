import { afterEach, describe, expect, it } from "vitest";
import { automaticPick } from "@/lib/gateway/auto-pick";
import type { MeasuredStat } from "@/lib/gateway/measured";
import {
  resetGatewayModelCache,
  type GatewayModel,
} from "@/lib/gateway/models";

// Live 2026-12-07: Code's automatic model on the free plan was the one
// verified top model outside UnoRouter. Production measured it at 73-184 s
// per agent decision and saw it time out four times in one run, yet every
// new run got it again: a verified model led the pick whatever was
// measured, because the measurement only reordered the verified ones among
// themselves. A verified model measured as slow or failing now competes
// with the rest under its penalty.

function model(id: string, rank: number): GatewayModel {
  return {
    ref: `nvidia:${id}`,
    provider: "nvidia",
    providerLabel: "NVIDIA",
    id,
    name: id,
    vendor: "x",
    free: true,
    reasoning: false,
    contextLength: null,
    inputPerMillionUsd: 0,
    outputPerMillionUsd: 0,
    rank,
  } as GatewayModel;
}

const VERIFIED = model("nvidia/nemotron-3-ultra-550b-a55b", 5);
const OTHER = model("qwen/qwen3-coder-480b-a35b-instruct", 8);
const POOL = [VERIFIED, OTHER, model("meta/llama-3.3-70b-instruct", 20)];

afterEach(() => {
  delete process.env.OSIRUS_VERIFIED_TOP_MODELS;
  resetGatewayModelCache();
});

function measured(stat: MeasuredStat) {
  return new Map([[VERIFIED.ref, stat]]);
}

describe("Code's automatic model", () => {
  it("is the verified model while production measures it answering well", () => {
    // Arrange
    process.env.OSIRUS_VERIFIED_TOP_MODELS = VERIFIED.ref;

    // Act
    const pick = automaticPick(
      POOL,
      measured({ calls: 12, failed: 0, p50Ms: 3_200 }),
      { coding: true },
    );

    // Assert
    expect(pick?.ref).toBe(VERIFIED.ref);
  });

  it("is another model once production measures the verified one slow and failing", () => {
    // Arrange: the live numbers -- a minute or more per decision, a third
    // of the decisions failed.
    process.env.OSIRUS_VERIFIED_TOP_MODELS = VERIFIED.ref;

    // Act
    const pick = automaticPick(
      POOL,
      measured({ calls: 9, failed: 3, p50Ms: 73_000 }),
      { coding: true },
    );

    // Assert
    expect(pick?.ref).toBe(OTHER.ref);
  });
});
