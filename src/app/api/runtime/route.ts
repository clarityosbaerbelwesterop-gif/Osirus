import { z } from "zod";
import { after } from "next/server";
import { auth, requireAuthConfiguration } from "@/lib/auth/server";
import { bootstrapProductIdentity } from "@/lib/auth/bootstrap";
import { executeRuntimeRun } from "@/lib/runtime/executor";
import { runFailureMessage } from "@/lib/runtime/errors";
import { encodeSse, keepAlive } from "@/lib/runtime/sse";
import { runtimeStartSchema, startProductRun } from "@/lib/runtime/start";
import type { RuntimePacket } from "@/lib/runtime/types";
import { hasSameOrigin, readJsonBody } from "@/lib/security/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: Request) {
  const suppliedCorrelationId = request.headers.get("x-request-id");
  const correlationId =
    z.string().uuid().safeParse(suppliedCorrelationId).data ??
    crypto.randomUUID();
  requireAuthConfiguration();
  const { data: session } = await auth.getSession();
  if (!session?.user) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  if (!hasSameOrigin(request)) {
    return Response.json({ error: "invalid_origin" }, { status: 403 });
  }
  if (
    !request.headers
      .get("content-type")
      ?.toLowerCase()
      .startsWith("application/json")
  ) {
    return Response.json({ error: "unsupported_media_type" }, { status: 415 });
  }

  const body = await readJsonBody(request);
  if (!body.ok) {
    return Response.json(
      { error: body.error },
      { status: body.error === "payload_too_large" ? 413 : 400 },
    );
  }

  const parsed = runtimeStartSchema.safeParse(body.value);
  if (!parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const identity = await bootstrapProductIdentity({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
  const verified = (session.user as { emailVerified?: unknown }).emailVerified;
  const started = await startProductRun({
    identity,
    user: {
      email: session.user.email ?? null,
      emailVerified: typeof verified === "boolean" ? verified : undefined,
    },
    data: parsed.data,
  });
  if (!started.ok)
    return Response.json(started.body, {
      status: started.status,
      ...(started.headers ? { headers: started.headers } : {}),
    });
  const prepared = started;
  const {
    capabilities,
    attachments,
    pinnedModel,
    modelAuto,
    codeMode,
    modelFallback,
  } = started;

  const encoder = new TextEncoder();
  // Settles when this request stops driving the run (finished, slice budget
  // spent, or the browser went away).
  let released: () => void = () => undefined;
  const requestDone = new Promise<void>((resolve) => {
    released = resolve;
  });
  // Work left after this request: ask for a tick at once instead of
  // waiting for the next scheduled one (runtime/background.ts). Outside a
  // request scope (unit tests) there is nothing to schedule after.
  try {
    after(async () => {
      await requestDone;
      const { continueInBackground } =
        await import("@/lib/runtime/background-kick");
      await continueInBackground({
        userId: identity.userId,
        runId: prepared.runId,
      });
    });
  } catch {
    // The scheduled ticks still pick the run up.
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const stopKeepAlive = keepAlive(controller);
      const emit = (packet: RuntimePacket) => {
        // After the browser went away the stream is closed and enqueue
        // throws; the run must not fail because nobody is listening.
        try {
          controller.enqueue(encoder.encode(encodeSse(packet)));
        } catch {
          // Viewer gone: the run continues and is read from the database.
        }
      };

      if (!prepared.created) {
        void import("@/lib/runtime/repository")
          .then(async ({ RuntimeRepository }) => {
            const repository = new RuntimeRepository(identity.userId);
            const snapshot = await repository.getSnapshot(prepared.runId);
            emit({ kind: "snapshot", snapshot });
            emit({
              kind: "done",
              runId: prepared.runId,
              status: snapshot.run.status,
            });
          })
          .catch((error: unknown) => {
            emit({
              kind: "error",
              runId: prepared.runId,
              message: runFailureMessage(error, pinnedModel),
            });
          })
          .finally(() => {
            stopKeepAlive();
            try {
              controller.close();
            } catch {
              // Already closed by a disconnect.
            }
            released();
          });
        return;
      }

      void executeRuntimeRun({
        identity,
        runId: prepared.runId,
        sessionId: prepared.sessionId,
        objective: parsed.data.objective,
        capabilities,
        emit,
        correlationId,
        attachments,
        mode: parsed.data.mode,
        pinnedModel,
        modelAuto,
        codeMode,
      })
        .catch((error: unknown) => {
          emit({
            kind: "error",
            runId: prepared.runId,
            message: runFailureMessage(error, pinnedModel),
          });
        })
        .finally(() => {
          stopKeepAlive();
          try {
            controller.close();
          } catch {
            // Already closed by a disconnect.
          }
          released();
        });
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Osirus-Run-Id": prepared.runId,
      "X-Osirus-Session-Id": prepared.sessionId,
      "X-Request-Id": correlationId,
      ...(modelFallback ? { "X-Osirus-Model-Fallback": modelFallback } : {}),
    },
  });
}
