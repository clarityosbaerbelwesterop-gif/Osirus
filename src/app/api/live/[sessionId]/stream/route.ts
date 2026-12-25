import { after } from "next/server";
import { isUuid } from "@/lib/gateway/threads";
import { decider, liveModels } from "@/lib/live/decide";
import { runLive } from "@/lib/live/loop";
import { accessOf } from "@/lib/live/service";
import { loadSession } from "@/lib/live/store";
import type { LiveEvent } from "@/lib/live/view";
import { guardAction, json } from "@/lib/product/api";
import { loadProductSession } from "@/lib/product/session";
import { keepAlive } from "@/lib/runtime/sse";
import { resolveSandbox } from "@/lib/sandbox";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * One request works this long, then the page opens the next one. Short, so
 * that a page that was closed is noticed even where the connection's end is
 * not reported: Osirus never works on unseen for longer than this.
 */
const SLICE_MS = 90_000;

/** The session itself: Osirus works while this stream is open. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const guard = await guardAction(request, { route: "live:stream", limit: 30 });
  if (!guard.ok) return guard.response;
  const { identity } = guard;
  const { sessionId } = await params;
  const session = await loadProductSession();
  const row = isUuid(sessionId) ? await loadSession(identity, sessionId) : null;
  if (!row || !session) return json({ error: "not_found" }, 404);

  const driver = await resolveSandbox();
  // Asked for once per request, while the computer is started or looked at.
  const models = accessOf(session.user).then((access) =>
    liveModels(identity, access, row.max_cost_usd),
  );
  models.catch(() => undefined);

  const gone = new AbortController();
  const leave = () => gone.abort();
  if (request.signal.aborted) leave();
  else request.signal.addEventListener("abort", leave, { once: true });

  const encoder = new TextEncoder();
  let finished = Promise.resolve();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const quiet = keepAlive(controller);
      const emit = (event: LiveEvent) => {
        if (gone.signal.aborted) return;
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
          );
        } catch {
          leave();
        }
      };
      finished = runLive(sessionId, {
        identity,
        driver,
        decide: decider(identity, models),
        emit,
        gone: gone.signal,
        until: Date.now() + SLICE_MS,
      })
        .catch((error: unknown) => {
          console.error(
            JSON.stringify({
              event: "live.stream_failed",
              error: error instanceof Error ? error.name : "unknown",
            }),
          );
        })
        .finally(() => {
          quiet();
          try {
            controller.close();
          } catch {
            // The page is gone already.
          }
        });
    },
    cancel: leave,
  });
  // A step that has begun is finished even when the page is closed.
  after(() => finished);
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
