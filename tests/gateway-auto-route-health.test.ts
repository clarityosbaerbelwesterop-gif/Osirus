import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetGatewayModelCache } from "@/lib/gateway/models";
import { GatewayProvider } from "@/lib/gateway/provider";

// Live 2026-12-07 (Code run 36a093ae, recorded for the trailer): the run's
// automatic model timed out four times in eight minutes. Every decision
// tried it first again and waited a minute for it before a fallback was
// asked, so the run made about one decision per four-minute slice and
// ended with "the change and the final test run could not be done".
// An automatic pick is the platform's choice: its chain follows live
// health, so a model that just failed goes behind the ones that did not.
// A model the person chose keeps going first.

const OR_MODELS = "https://openrouter.ai/api/v1/models";
const PIN = "acme/pin-70b:free";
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

function answer(text: string) {
  return new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** The pin is overloaded; the backup answers. */
function service(tried: string[]) {
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) === OR_MODELS)
      return Response.json({ data: [{ id: PIN }, { id: BACKUP }] });
    const model = String(JSON.parse(String(init?.body)).model);
    tried.push(model);
    if (model === PIN) return new Response("overloaded", { status: 503 });
    return answer(`from ${model}`);
  }) as typeof fetch;
}

async function twoDecisions(options: { automatic: boolean }) {
  const tried: string[] = [];
  const provider = new GatewayProvider({
    ref: `openrouter:${PIN}`,
    autoFallback: true,
    ...(options.automatic ? { routeByHealth: true } : {}),
    fetchImpl: service(tried),
  });
  const ask = (requestId: string) =>
    provider.complete({
      requestId,
      role: "CODING",
      messages: [{ role: "user", content: "Nächster Schritt?" }],
    });
  const first = await ask("decision-1");
  const firstTried = tried.splice(0);
  const second = await ask("decision-2");
  return { first, firstTried, second, secondTried: tried };
}

describe("an automatically picked model that just failed", () => {
  it("goes behind the model that answered on the next decision", async () => {
    // Act
    const run = await twoDecisions({ automatic: true });

    // Assert: the first decision found out; the second went straight to
    // the model that answers.
    expect(run.firstTried).toEqual([PIN, BACKUP]);
    expect(run.first.text).toBe(`from ${BACKUP}`);
    expect(run.secondTried[0]).toBe(BACKUP);
    expect(run.second.text).toBe(`from ${BACKUP}`);
  });
});

describe("a model the person chose", () => {
  it("is asked first on every decision, even after a failure", async () => {
    // Act
    const run = await twoDecisions({ automatic: false });

    // Assert
    expect(run.secondTried[0]).toBe(PIN);
    expect(run.second.text).toBe(`from ${BACKUP}`);
  });
});
