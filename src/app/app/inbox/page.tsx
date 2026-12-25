import type { Metadata, Route } from "next";
import Link from "next/link";
import { InboxView, type InboxItem } from "@/components/inbox/inbox-view";
import { PageFrame } from "@/components/shell/page-frame";
import { listApprovals } from "@/lib/product/approvals";
import { listNotifications } from "@/lib/product/notifications";
import { requireProductSession } from "@/lib/product/session";
import { approvalView } from "@/lib/ui/approval-view";
import {
  parseSessionSurface,
  sessionHref as surfaceSessionHref,
} from "@/lib/product/surfaces";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Posteingang" };

type Tab = "needs-you" | "completed" | "failed" | "updates";

const TABS: Array<{ id: Tab; label: string; empty: string }> = [
  {
    id: "needs-you",
    label: "Wartet auf dich",
    empty: "Gerade wartet nichts auf dich.",
  },
  {
    id: "completed",
    label: "Erledigt",
    empty: "Noch nichts, das im Hintergrund fertig wurde.",
  },
  { id: "failed", label: "Fehlgeschlagen", empty: "Nichts fehlgeschlagen." },
  { id: "updates", label: "Neuigkeiten", empty: "Keine Neuigkeiten." },
];

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { identity } = await requireProductSession();
  const { tab: rawTab } = await searchParams;
  const tab: Tab = TABS.some((item) => item.id === rawTab)
    ? (rawTab as Tab)
    : "needs-you";
  const [notifications, pending] = await Promise.all([
    listNotifications(identity),
    listApprovals(identity, "pending", 50),
  ]);

  // A Code run or an agent task opens on its own page, where its approval
  // card is; a plain link to /app would open the chat instead.
  const sessionHref = (
    sessionId: string | null,
    surface?: unknown,
    botId?: string | null,
    cloudAgentId?: string | null,
  ) =>
    sessionId
      ? surfaceSessionHref({
          id: sessionId,
          surface: parseSessionSurface(surface),
          botId,
          cloudAgentId,
        })
      : botId
        ? `/app/agents/${botId}`
        : null;

  // Pending approvals are live state, not notifications: they leave the list
  // the moment they are decided or expire.
  const pendingItems: InboxItem[] = pending.map((row) => {
    const view = approvalView(row);
    return {
      id: `approval:${view.id}`,
      kind: "approval_pending",
      title: `Freigabe: ${view.title}`,
      body: row.objective ? `Für „${row.objective}“` : view.scope,
      href:
        sessionHref(
          row.session_id,
          row.session_surface,
          null,
          row.cloud_agent_id,
        ) ?? "/app/approvals",
      read: false,
      createdAt: view.createdAt ?? new Date().toISOString(),
    };
  });
  const toItem = (n: (typeof notifications)[number]): InboxItem => ({
    id: n.id,
    kind: n.kind,
    title: n.title,
    body: n.body,
    href:
      n.kind === "connector_expired"
        ? "/app/connections"
        : n.kind === "team_member" || n.kind === "team_task"
          ? `/app/team${n.teamTaskId ? `/tasks/${n.teamTaskId}` : ""}`
          : (sessionHref(
              n.sessionId,
              n.sessionSurface,
              n.botId,
              n.cloudAgentId,
            ) ?? (n.automationId ? "/app/automations" : null)),
    read: n.read,
    createdAt: n.createdAt,
  });

  const byTab: Record<Tab, InboxItem[]> = {
    "needs-you": [
      ...pendingItems,
      ...notifications
        .filter(
          (n) =>
            !n.read &&
            (n.kind === "run_blocked" ||
              n.kind === "bot_message" ||
              n.kind === "connector_expired" ||
              n.kind === "team_task" ||
              n.kind === "cancellation_received"),
        )
        .map(toItem),
    ],
    completed: notifications
      .filter((n) => n.kind === "automation_completed")
      .map(toItem),
    failed: notifications
      .filter((n) => n.kind === "automation_failed" || n.kind === "run_blocked")
      .map(toItem),
    updates: notifications
      .filter(
        (n) =>
          n.kind === "bot_message" ||
          n.kind === "routine_skipped" ||
          n.kind === "connector_expired" ||
          n.kind === "approval_needed" ||
          n.kind === "team_member" ||
          n.kind === "team_task" ||
          n.kind === "cancellation_received",
      )
      .map(toItem),
  };
  const counts = Object.fromEntries(
    TABS.map((item) => [
      item.id,
      byTab[item.id].filter((entry) => !entry.read).length,
    ]),
  ) as Record<Tab, number>;
  const current = TABS.find((item) => item.id === tab)!;
  const unreadIds = byTab[tab]
    .filter((item) => !item.read && item.kind !== "approval_pending")
    .map((item) => item.id);

  return (
    <PageFrame
      title="Posteingang"
      lede="Nur, was auf dich wartet oder fertig wurde, während du weg warst. Der laufende Fortschritt bleibt in der jeweiligen Unterhaltung."
    >
      <nav className="filter-tabs" aria-label="Bereiche des Posteingangs">
        {TABS.map((item) => (
          <Link
            key={item.id}
            href={`/app/inbox?tab=${item.id}` as Route}
            aria-current={item.id === tab ? "page" : undefined}
          >
            {item.label}
            {counts[item.id] ? (
              <span className="count">{counts[item.id]}</span>
            ) : null}
          </Link>
        ))}
      </nav>
      <div className="section">
        <InboxView
          items={byTab[tab]}
          unreadIds={unreadIds}
          emptyTitle={current.empty}
        />
      </div>
    </PageFrame>
  );
}
