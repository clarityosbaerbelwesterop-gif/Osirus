import { describe, expect, it } from "vitest";
import { computerHonesty } from "../src/lib/agents/computer-honesty";
import {
  publicCodeModel,
  publicModel,
  type GatewayModel,
} from "../src/lib/gateway/models";

const sample: GatewayModel = {
  ref: "openrouter:openai/gpt-5",
  provider: "openrouter",
  providerLabel: "OpenRouter",
  id: "openai/gpt-5",
  name: "GPT-5",
  vendor: "OpenAI",
  free: false,
  reasoning: true,
  contextLength: 400000,
  inputPerMillionUsd: 1,
  outputPerMillionUsd: 4,
  rank: 12,
};

describe("Code names a catalog model; the shared list does not", () => {
  it("keeps the provider and the reference off both payloads", () => {
    const shared = publicModel(sample);
    const code = publicCodeModel(sample);
    expect(shared).not.toHaveProperty("name");
    expect(JSON.stringify(shared)).not.toMatch(/openrouter|openai\/gpt-5/i);
    expect(code.name).toBe("GPT-5");
    expect(code.id).toBe(shared.id);
    expect(JSON.stringify(code)).not.toMatch(/openrouter/i);
  });
});

describe("the cloud computer stays honest", () => {
  it("is not an always-on desktop and has no open internet", () => {
    const honesty = computerHonesty();
    expect(honesty.alwaysOn).toBe(false);
    expect(honesty.openInternet).toBe(false);
    expect(honesty.summary).toMatch(/schläft/);
    expect(honesty.summary).toMatch(/kein offenes Internet/i);
    expect(honesty.network).toMatch(/PyPI/);
  });
});
