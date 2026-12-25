import { afterResponse, inWords, notFound } from "@/lib/cloud-agents/api";
import { stopCloudAgent } from "@/lib/cloud-agents/stop";
import { isUuid } from "@/lib/gateway/threads";
import { guardAction, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Its files are copied off its computer after the answer.
export const maxDuration = 300;

export async function POST(
  request: Request,
  context: { params: Promise<{ cloudAgentId: string }> },
) {
  const guard = await guardAction(request, {
    route: "cloud-agents.write",
    limit: 30,
  });
  if (!guard.ok) return inWords(guard.response);
  const { cloudAgentId } = await context.params;
  if (!isUuid(cloudAgentId)) return notFound();
  const stopped = await stopCloudAgent(guard.identity, cloudAgentId);
  if (stopped.outcome === "missing") return notFound();
  if (stopped.outcome === "over")
    return json(
      { error: "not_working", message: "Er arbeitet nicht mehr." },
      409,
    );
  afterResponse(stopped.work);
  return json({ outcome: stopped.outcome });
}
