import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  listGatewayModels,
  resetGatewayModelCache,
} from "@/lib/gateway/models";
import { GatewayProvider } from "@/lib/gateway/provider";

// Provider diagnostics 2026-12-07 16:53: all three UnoRouter keys valid
// (usage HTTP 200, unlimited quota), yet 7 of 10 free models answered HTTP
// 403 while gemini-3.6-flash:free and gemini-flash-lite-latest:free
// answered on the same keys. A 403 from every key for one model was read as
// "every key refused": the whole provider left the lists for an hour and
// the call skipped its other models -- the free plan lost the two models
// that answer because of one that does not. A 403 is about the model it was
// asked for; a 401 still takes the provider out.

const OR_MODELS = "https://openrouter.ai/api/v1/models";
const BLOCKED = "acme/blocked-70b:free";
const OPEN = "acme/open-70b:free";
const saved = process.env.OPENROUTER_API_KEY;

beforeEach(() => {
  process.env.OPENROUTER_API_KEY = "or-key";
  resetGatewayModelCache();
});
afterEach(() => {
  if (saved === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = saved;
  resetGatewayModelCache();
});

function answer(text: string) {
  return new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}

function service(refusal: { status: number; body: string }) {
  const tried: string[] = [];
  const impl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) === OR_MODELS)
      return Response.json({ data: [{ id: BLOCKED }, { id: OPEN }] });
    const model = String(JSON.parse(String(init?.body)).model);
    tried.push(model);
    if (model === BLOCKED)
      return new Response(refusal.body, { status: refusal.status });
    return answer(`from ${model}`);
  }) as typeof fetch;
  return { impl, tried };
}

async function ask(impl: typeof fetch) {
  return new GatewayProvider({
    ref: `openrouter:${BLOCKED}`,
    autoFallback: true,
    fetchImpl: impl,
  }).complete({
    requestId: "refusal",
    role: "FAST",
    messages: [{ role: "user", content: "Hallo" }],
  });
}

describe("a model every key refuses with 403", () => {
  it("is answered by another model of the same provider, which stays listed", async () => {
    // Arrange
    const { impl, tried } = service({ status: 403, body: "Forbidden" });

    // Act
    const result = await ask(impl);
    const after = await listGatewayModels({ fetchImpl: impl });

    // Assert
    expect(tried).toEqual([BLOCKED, OPEN]);
    expect(result.text).toBe(`from ${OPEN}`);
    const listed = after.models.map((model) => model.id);
    expect(listed).toContain(OPEN);
    expect(listed).not.toContain(BLOCKED);
  });
});

describe("a key the provider refuses with 401", () => {
  it("still takes the provider out of the lists", async () => {
    // Arrange
    const { impl } = service({
      status: 401,
      body: '{"error":{"message":"Invalid API key"}}',
    });

    // Act
    await ask(impl).catch(() => undefined);
    const after = await listGatewayModels({ fetchImpl: impl });

    // Assert
    expect(after.models).toEqual([]);
  });
});
