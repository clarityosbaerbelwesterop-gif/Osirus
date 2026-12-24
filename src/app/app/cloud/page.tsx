import type { Metadata } from "next";
import { CloudAgentsHome } from "@/components/cloud-agents/cloud-agents-home";
import { requestAllowance } from "@/lib/cloud-agents/api";
import { listCloudAgents } from "@/lib/cloud-agents/store";
import { cloudAgentView } from "@/lib/cloud-agents/types";
import { requireProductSession } from "@/lib/product/session";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Cloud Agents" };

export default async function CloudAgentsPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  const { identity } = await requireProductSession();
  const view = cloudAgentView((await searchParams).view);
  const list = await listCloudAgents(
    identity,
    await requestAllowance(identity),
    { view },
  );
  return <CloudAgentsHome view={view} initial={list} />;
}
