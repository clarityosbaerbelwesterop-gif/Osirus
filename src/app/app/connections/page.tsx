import type { Metadata } from "next";
import { ConnectionsView } from "@/components/connections/connections-view";
import { PageFrame } from "@/components/shell/page-frame";
import { loadConnections } from "@/lib/product/connections";
import { requireProductSession } from "@/lib/product/session";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Verbindungen" };

export default async function ConnectionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { identity } = await requireProductSession();
  const [data, back] = await Promise.all([
    loadConnections(identity),
    searchParams,
  ]);
  const one = (key: string) =>
    typeof back[key] === "string" ? back[key] : undefined;
  return (
    <PageFrame
      title="Verbindungen"
      lede="Was Osirus in deinem Namen erreichen kann und ob jede Verbindung gerade funktioniert."
    >
      <ConnectionsView
        github={data.github}
        mcp={data.mcp}
        services={data.services}
        outcome={{
          connected: one("connected"),
          unanswered: one("unanswered"),
          failed: one("signin"),
        }}
        platforms={data.platforms}
        webhooks={data.webhooks}
      />
    </PageFrame>
  );
}
