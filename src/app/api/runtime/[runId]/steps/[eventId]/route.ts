import { z } from "zod";
import { auth, requireAuthConfiguration } from "@/lib/auth/server";
import { RuntimeRepository } from "@/lib/runtime/repository";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const paramsSchema = z.object({
  runId: z.string().uuid(),
  eventId: z.string().uuid(),
});

/**
 * What one step of a run did (its command and output, or its diff), read
 * when the person opens that step. The run snapshot leaves traces out so
 * its two-second poll stays small. Row-level security answers "not found"
 * for a run the caller cannot see.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ runId: string; eventId: string }> },
) {
  requireAuthConfiguration();
  const { data: session } = await auth.getSession();
  if (!session?.user) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const params = paramsSchema.safeParse(await context.params);
  if (!params.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const trace = await new RuntimeRepository(session.user.id).stepTrace(
    params.data.runId,
    params.data.eventId,
  );
  if (!trace) return Response.json({ error: "not_found" }, { status: 404 });
  // A finished step never changes: the browser may keep it.
  return Response.json(
    { trace },
    { headers: { "Cache-Control": "private, max-age=3600" } },
  );
}
