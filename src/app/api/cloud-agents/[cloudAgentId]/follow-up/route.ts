import {
  afterResponse,
  followUpSchema,
  inWords,
  notFound,
  refused,
  requestUser,
  TEXT_BYTES,
} from "@/lib/cloud-agents/api";
import { continueCloudAgent } from "@/lib/cloud-agents/start";
import { isUuid } from "@/lib/gateway/threads";
import { guardWrite, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// The next run's first slice, as for a new agent.
export const maxDuration = 300;

/** A further message to an agent that is done: it goes on from there. */
export async function POST(
  request: Request,
  context: { params: Promise<{ cloudAgentId: string }> },
) {
  const guard = await guardWrite(request, {
    schema: followUpSchema,
    route: "cloud-agents.start",
    limit: 6,
    maxBytes: TEXT_BYTES,
  });
  if (!guard.ok) return inWords(guard.response);
  const { cloudAgentId } = await context.params;
  if (!isUuid(cloudAgentId)) return notFound();
  const { requestId, text, ...settings } = guard.body;
  const started = await continueCloudAgent({
    identity: guard.identity,
    user: await requestUser(),
    cloudAgentId,
    requestId,
    text,
    settings,
  });
  if (!started.ok) return refused(started);
  afterResponse(started.work);
  return json({ id: started.cloudAgentId }, started.work ? 201 : 200);
}
