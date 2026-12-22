import { z } from "zod";
import { auth, requireAuthConfiguration } from "@/lib/auth/server";
import { settleCancellation } from "@/lib/coding/report-run";
import { abortLocalRun } from "@/lib/runtime/cancellation";
import { RuntimeRepository } from "@/lib/runtime/repository";
import { hasSameOrigin } from "@/lib/security/request";
import {
  enforceRateLimit,
  RateLimitError,
  RateLimitUnavailableError,
} from "@/lib/security/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const paramsSchema = z.object({ runId: z.string().uuid() });

export async function POST(
  request: Request,
  context: { params: Promise<{ runId: string }> },
) {
  requireAuthConfiguration();
  const { data: session } = await auth.getSession();
  if (!session?.user) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!hasSameOrigin(request)) {
    return Response.json({ error: "invalid_origin" }, { status: 403 });
  }

  const parsed = paramsSchema.safeParse(await context.params);
  if (!parsed.success) {
    return Response.json({ error: "invalid_run_id" }, { status: 400 });
  }

  const repository = new RuntimeRepository(session.user.id);
  try {
    await enforceRateLimit({
      subject: `user:${session.user.id}`,
      route: "runtime.cancel",
      limit: 30,
    });
  } catch (error) {
    if (error instanceof RateLimitError) {
      return Response.json({ error: "rate_limited" }, { status: 429 });
    }
    if (error instanceof RateLimitUnavailableError) {
      return Response.json({ error: "service_unavailable" }, { status: 503 });
    }
    throw error;
  }
  const run = await repository.requestCancellation(parsed.data.runId);
  if (!run) return Response.json({ error: "not_found" }, { status: 404 });

  abortLocalRun(parsed.data.runId);
  // A worker holding the run acknowledges the cancel itself. With none left
  // -- the request that drove it has ended -- close it here, or it would
  // stay `cancelling` until a scheduler tick that may be hours away.
  const settled =
    run.status === "cancelling" &&
    (await settleCancellation(repository, parsed.data.runId));
  return Response.json({
    runId: parsed.data.runId,
    status: settled ? "cancelled" : run.status,
  });
}
