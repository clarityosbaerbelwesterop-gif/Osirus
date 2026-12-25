import { expect, vi } from "vitest";
import type { TestDatabase, TestIdentity } from "./pglite";

// The model providers for tests of what the AI writes in the team hub,
// replaced at the network: each call is noted, and the test answers it.

export const OWN_KEY = "sk-own-test-key-1234567890ABCD";
export const OWN = "https://api.openai.com/v1";

export type ModelCall = {
  url: string;
  auth: string | null;
  signal: AbortSignal | null;
  body: {
    model: string;
    messages: Array<{ role: string; content: string }>;
    tools?: unknown;
  };
};

const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const piece = (text: string) =>
  frame({ choices: [{ delta: { content: text } }] });
const STREAM = { headers: { "content-type": "text/event-stream" } };

/** A streamed answer, as every provider sends it: 900 tokens in, 300 out. */
export const answered = (text: string) =>
  new Response(
    piece(text) +
      frame({
        choices: [],
        usage: { prompt_tokens: 900, completion_tokens: 300 },
      }) +
      "data: [DONE]\n\n",
    STREAM,
  );

/** Begins to answer and goes on for ever, until the call is ended. */
export const unending = (call: ModelCall, text: string) =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(piece(text)));
        call.signal?.addEventListener("abort", () =>
          controller.error(call.signal!.reason),
        );
      },
    }),
    STREAM,
  );

/** For one test; vi.unstubAllGlobals takes it away again. */
export function stubModels(text: string) {
  const models = {
    calls: [] as ModelCall[],
    reply: (_: ModelCall): Response | Promise<Response> => answered(text),
  };
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `${OWN}/models`)
        return Response.json({ data: [{ id: "gpt-6" }] });
      if (url.endsWith("/models"))
        return Response.json({
          data: [
            {
              id: "z-ai/glm-5.3",
              pricing: { prompt: "0.000001", completion: "0.000002" },
              context_length: 200_000,
            },
          ],
        });
      const call: ModelCall = {
        url,
        auth: new Headers(init?.headers).get("authorization"),
        signal: init?.signal ?? null,
        body: JSON.parse(String(init?.body)) as ModelCall["body"],
      };
      models.calls.push(call);
      return models.reply(call);
    },
  );
  return models;
}

/** What the AI was told: the rules, and what stands between the two marks. */
export function told(call: ModelCall) {
  const text = call.body.messages.at(-1)!.content;
  const mark = /=== [0-9a-f]{12} ===/.exec(text)![0];
  const [rules, material, after] = text.split(`\n${mark}\n`);
  // The second mark ends the text.
  expect(after).toBeUndefined();
  expect(material!.endsWith(`\n${mark}`)).toBe(true);
  return { rules: rules!, material: material!.slice(0, -mark.length - 1) };
}

/** Uses this much of the person's budget, just now. */
export const spend = (db: TestDatabase, person: TestIdentity, usd: number) =>
  db.raw(
    `insert into osirus.model_calls
       (organization_id, workspace_id, provider, model, logical_role, status,
        estimated_cost_usd, request_metadata, completed_at)
     values ($1, $2, 'test', 'test:model', 'CHAT', 'completed', $4,
             jsonb_build_object('userId', $3::text), now())`,
    [person.organizationId, person.workspaceId, person.userId, usd],
  );

/** What the team hub's calls to a model have cost a person. */
export const teamCalls = (db: TestDatabase, person: TestIdentity) =>
  db.raw<{ provider: string; status: string; cost: number }>(
    `select provider, status, estimated_cost_usd::float8 as cost
       from osirus.model_calls
      where request_metadata->>'userId' = $1
        and request_metadata->>'surface' = 'team'`,
    [person.userId],
  );
