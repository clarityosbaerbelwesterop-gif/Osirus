import { z } from "zod";
import { currentSession, startSession } from "@/lib/live/service";
import { guardRead, guardWrite, json } from "@/lib/product/api";
import { loadProductSession } from "@/lib/product/session";
import { resolveSandbox } from "@/lib/sandbox";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const schema = z.object({
  goal: z.string().trim().min(1).max(2000),
  shape: z.enum(["wide", "tall"]).default("wide"),
});

/** The person's open session, so a reloaded page goes on with it. */
export async function GET() {
  const guard = await guardRead({ route: "live:read", limit: 60 });
  if (!guard.ok) return guard.response;
  return json({
    session: await currentSession(guard.identity, await resolveSandbox()),
  });
}

/** Creates the session; its computer starts with the first stream. */
export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema,
    route: "live:start",
    limit: 6,
  });
  if (!guard.ok) return guard.response;
  const session = await loadProductSession();
  if (!session) return json({ error: "unauthorized" }, 401);
  const started = await startSession(
    session.user,
    guard.identity,
    await resolveSandbox(),
    guard.body,
  );
  if (started.ok) return json({ session: started.session }, 201);
  const response = json(started.body, started.status);
  if (started.retryAfterMs)
    response.headers.set(
      "Retry-After",
      String(Math.ceil(started.retryAfterMs / 1000)),
    );
  return response;
}
