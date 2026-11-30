import type { Route } from "next";
import { redirect } from "next/navigation";
import { ChatHub } from "@/components/chat/chat-hub";
import { PastTaskNotice } from "@/components/chat/past-task-notice";
import { loadSurfaceThread } from "@/lib/product/surface-thread";
import { requireProductSession } from "@/lib/product/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Past tasks of the agent surface, read-only. The Rouge Agent left the
 * product (owner's decision 2026-11-30): this page takes no new task, and a
 * visit without a past task opens Agents. Tasks an automation ran stay here
 * too, with their results.
 */
export default async function AgentArchivePage({
  searchParams,
}: {
  searchParams: Promise<{ session?: string }>;
}) {
  const params = await searchParams;
  if (!params.session || !UUID.test(params.session)) redirect("/app" as Route);
  const { identity } = await requireProductSession();
  const state = await loadSurfaceThread({
    userId: identity.userId,
    workspaceId: identity.workspaceId,
    surface: "agent",
    session: params.session,
  });
  if (!state.sessionId) redirect("/app" as Route);

  return (
    <ChatHub
      key={`agent:${state.sessionId}`}
      kind="agent"
      titleFallback="Auftrag"
      workspaceName={identity.workspaceName}
      initialSessionId={state.sessionId}
      initialMessages={state.messages}
      initialRunId={state.activeRunId}
      initialSnapshotRunId={state.recentRunId}
      locked={<PastTaskNotice />}
    />
  );
}
