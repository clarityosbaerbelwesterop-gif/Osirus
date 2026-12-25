import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetGatewayModelCache } from "@/lib/gateway/models";
import { GatewayProvider } from "@/lib/gateway/provider";

// Live 2026-12-07 17:15-17:19 (the trailer's Code run 5e044667): one agent
// decision went to a model that kept streaming without ever finishing. Its
// chunks kept re-arming the idle watchdog, so nothing ended the attempt
// until the slice's deadline 3 min 45 s later; the decision was then made
// again in the next slice. When the platform picked the model, an attempt
// that has not finished within its budget now goes to the next model, and
// the slow one steps behind the others. A model the person chose is
// waited for.

const OR_MODELS = "https://openrouter.ai/api/v1/models";
const PIN = "acme/dawdler-70b:free";
const BACKUP = "acme/backup-70b:free";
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

function frame(delta: Record<string, unknown>) {
  return `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
}

/** Streams a thought every 20 ms and never finishes, until aborted. */
function endless(
  signal: AbortSignal | null | undefined,
  delta: Record<string, unknown> = { reasoning_content: "hmm " },
) {
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        timer = setInterval(
          () => controller.enqueue(encoder.encode(frame(delta))),
          20,
        );
        signal?.addEventListener("abort", () => {
          clearInterval(timer);
          controller.error(signal.reason);
        });
      },
      cancel() {
        clearInterval(timer);
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function service(tried: string[]) {
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) === OR_MODELS)
      return Response.json({ data: [{ id: PIN }, { id: BACKUP }] });
    const model = String(JSON.parse(String(init?.body)).model);
    tried.push(model);
    if (model === PIN) return endless(init?.signal);
    return new Response(
      `${frame({ content: `from ${model}` })}data: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    );
  }) as typeof fetch;
}

describe("an automatically picked model that streams without finishing", () => {
  it("is given up after the attempt budget and the next model answers", async () => {
    // Arrange
    const tried: string[] = [];
    const provider = new GatewayProvider({
      ref: `openrouter:${PIN}`,
      autoFallback: true,
      routeByHealth: true,
      attemptBudgetMs: 300,
      fetchImpl: service(tried),
    });
    const ask = (requestId: string) =>
      provider.complete({
        requestId,
        role: "CODING",
        messages: [{ role: "user", content: "Nächster Schritt?" }],
      });

    // Act
    const startedAt = Date.now();
    const first = await ask("decision-1");
    const tookMs = Date.now() - startedAt;
    const firstTried = tried.splice(0);
    const second = await ask("decision-2");

    // Assert
    expect(firstTried).toEqual([PIN, BACKUP]);
    expect(first.text).toBe(`from ${BACKUP}`);
    expect(tookMs).toBeLessThan(2_000);
    // The slow model now goes behind the one that answered.
    expect(tried[0]).toBe(BACKUP);
    expect(second.text).toBe(`from ${BACKUP}`);
  });
});

describe("a free model that never writes a word", () => {
  /** Accepts the request and says nothing. */
  const mute = (signal: AbortSignal | null | undefined) =>
    new Promise<Response>((_, reject) =>
      signal?.addEventListener("abort", () => reject(signal.reason)),
    );
  /** Keeps the line open with chunks that hold no word. */
  const humming = (signal: AbortSignal | null | undefined) =>
    Promise.resolve(endless(signal, { content: "" }));

  const provider = (
    tried: string[],
    pin: typeof mute,
    fallbackRefs?: string[],
  ) => {
    const answering = service(tried);
    return new GatewayProvider({
      ref: `openrouter:${PIN}`,
      autoFallback: true,
      fallbackRefs,
      routeByHealth: true,
      freeSilenceMs: 150,
      attemptBudgetMs: 1_200,
      fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
        const asksPin =
          String(url) !== OR_MODELS &&
          JSON.parse(String(init?.body)).model === PIN;
        if (!asksPin) return answering(url, init);
        tried.push(PIN);
        return pin(init?.signal);
      }) as typeof fetch,
    });
  };
  const ask = (of: GatewayProvider) =>
    of.complete({
      requestId: "decision",
      role: "CODING",
      messages: [{ role: "user", content: "Nächster Schritt?" }],
    });

  it.each([
    ["says nothing at all", mute],
    ["only keeps the line open", humming],
  ])("makes room long before its budget is over when it %s", async (_, pin) => {
    const tried: string[] = [];
    const startedAt = Date.now();

    const answer = await ask(provider(tried, pin));

    expect(answer.text).toBe(`from ${BACKUP}`);
    expect(tried).toEqual([PIN, BACKUP]);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("keeps its whole budget when nobody is behind it", async () => {
    const startedAt = Date.now();

    const answer = ask(provider([], humming, []));

    await expect(answer).rejects.toMatchObject({ code: "timeout" });
    expect(Date.now() - startedAt).toBeGreaterThan(1_000);
  });

  it("is waited for once it has begun to think", async () => {
    // Thoughts from the start, and never an answer: the budget ends it.
    const tried: string[] = [];
    const startedAt = Date.now();

    await ask(provider(tried, (signal) => Promise.resolve(endless(signal))));

    expect(tried).toEqual([PIN, BACKUP]);
    expect(Date.now() - startedAt).toBeGreaterThan(1_000);
  });
});
