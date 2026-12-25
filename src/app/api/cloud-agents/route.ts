import {
  afterResponse,
  inWords,
  refused,
  requestAllowance,
  requestUser,
  startSchema,
  TEXT_BYTES,
} from "@/lib/cloud-agents/api";
import { startCloudAgent } from "@/lib/cloud-agents/start";
import { listCloudAgents } from "@/lib/cloud-agents/store";
import { cloudAgentView } from "@/lib/cloud-agents/types";
import { guardRead, guardWrite, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// The agent's first slice runs after the answer, inside this function.
export const maxDuration = 300;

/** The person's cloud agents, a page of one filter. */
export async function GET(request: Request) {
  const guard = await guardRead({ route: "cloud-agents.read", limit: 120 });
  if (!guard.ok) return inWords(guard.response);
  const { searchParams } = new URL(request.url);
  const before = new Date(searchParams.get("before") ?? "");
  return json(
    await listCloudAgents(
      guard.identity,
      await requestAllowance(guard.identity),
      {
        view: cloudAgentView(searchParams.get("view")),
        before: Number.isNaN(before.getTime()) ? null : before.toISOString(),
      },
    ),
  );
}

/** Hands a goal to a new cloud agent, which goes on without this page. */
export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema: startSchema,
    route: "cloud-agents.start",
    limit: 6,
    maxBytes: TEXT_BYTES,
  });
  if (!guard.ok) return inWords(guard.response);
  const { requestId, goal, repository, permission, model, effort } = guard.body;
  const started = await startCloudAgent({
    identity: guard.identity,
    user: await requestUser(),
    requestId,
    goal,
    repository,
    settings: { permission, model, effort },
  });
  if (!started.ok) return refused(started);
  afterResponse(started.work);
  return json({ id: started.cloudAgentId }, started.work ? 201 : 200);
}
