import { z } from "zod";
import {
  decideToolBundle,
  decideToolRequest,
  undoToolBundle,
} from "@/lib/agents/bot-tools";
import { publicToolRequest } from "@/lib/agents/bot-tool-call";
import { WORK_LIMITS, publicToolBundle } from "@/lib/agents/bot-tool-plan";
import { guardWrite, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// A card holds its approval for WORK_LIMITS.holdMs, then runs the approved
// actions one after another, each capped at WORK_LIMITS.callMs; a turn plans
// at most WORK_LIMITS.steps of them. A cloud agent started here begins first
// and works on in what is left (cloud-agents/bot-tool.ts).
export const maxDuration = 300;

// The person's answer to a bot's tool work.
//
// A card (bundleId + decisions): each approved action runs once, in the
// order planned, with the input as the person approved or edited it; the
// others are recorded as not run. For ten seconds nothing runs yet.
// Taking it back (bundleId + undo): within those seconds the card waits
// again, as if nobody had answered it.
// A single request (approve): the older one-call card, still answered for
// messages written before the card existed.
//
// Either way the bot's answer follows as a normal chat turn (toolMessageId).

const decision = z.object({
  id: z.string().uuid(),
  approve: z.boolean(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

const schema = z.union([
  z.object({
    sessionId: z.string().uuid(),
    messageId: z.string().uuid(),
    bundleId: z.string().uuid(),
    decisions: z.array(decision).max(WORK_LIMITS.steps),
  }),
  z.object({
    sessionId: z.string().uuid(),
    messageId: z.string().uuid(),
    bundleId: z.string().uuid(),
    undo: z.literal(true),
  }),
  z.object({
    sessionId: z.string().uuid(),
    messageId: z.string().uuid(),
    approve: z.boolean(),
  }),
]);

const GONE = {
  error: "not_found",
  message: "Diese Anfrage gibt es nicht mehr.",
};

export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema,
    route: "chat.tool",
    limit: 20,
    // Edited inputs travel back with the decisions.
    maxBytes: 80_000,
  });
  if (!guard.ok) return guard.response;
  const body = guard.body;
  try {
    if ("bundleId" in body) {
      const bundle =
        "undo" in body
          ? await undoToolBundle(guard.identity, body)
          : await decideToolBundle(guard.identity, body);
      if (!bundle) return json(GONE, 404);
      return json({ bundle: publicToolBundle(bundle, guard.identity.userId) });
    }
    const decided = await decideToolRequest(guard.identity, body);
    if (!decided) return json(GONE, 404);
    return json({ request: publicToolRequest(decided) });
  } catch {
    // What already ran is saved on the card; the next load shows it.
    return json(
      {
        error: "internal",
        message: "Das hat nicht geklappt. Lade den Chat neu und sieh nach.",
      },
      500,
    );
  }
}
