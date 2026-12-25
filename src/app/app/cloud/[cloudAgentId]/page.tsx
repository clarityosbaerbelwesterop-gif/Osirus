import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CloudAgentView } from "@/components/cloud-agents/cloud-agent-view";
import { cloudAgentDetail } from "@/lib/cloud-agents/detail";
import { isUuid } from "@/lib/gateway/threads";
import { requireProductSession } from "@/lib/product/session";
import { RuntimeRepository } from "@/lib/runtime/repository";
import type { RunSnapshot } from "@/lib/runtime/types";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Cloud Agent" };

/** The run as the page reads it again later: from the API, so as JSON. */
async function firstLook(userId: string, runId: string | null) {
  if (!runId) return null;
  const snapshot = await new RuntimeRepository(userId)
    .getSnapshot(runId)
    .catch(() => null);
  return JSON.parse(JSON.stringify(snapshot)) as RunSnapshot | null;
}

export default async function CloudAgentPage({
  params,
}: {
  params: Promise<{ cloudAgentId: string }>;
}) {
  const { identity } = await requireProductSession();
  const { cloudAgentId } = await params;
  const agent = isUuid(cloudAgentId)
    ? await cloudAgentDetail(identity, cloudAgentId)
    : null;
  if (!agent) notFound();
  return (
    <CloudAgentView
      key={agent.id}
      initial={agent}
      initialRun={await firstLook(identity.userId, agent.runId)}
    />
  );
}
