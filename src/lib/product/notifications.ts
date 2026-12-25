import "server-only";
import { queryAs } from "../db/client";

// Notifications: only the things a person has to know or act on. Each has a
// dedupe key, so a re-checked approval or a retried run produces one entry,
// not one per attempt. Internal progress events never become notifications.

import {
  OPERATOR_ONLY_KINDS,
  type InboxNotificationKind,
  type NotificationKind,
} from "./notifications-types";
export type { NotificationKind };

export type NotificationView = {
  id: string;
  kind: InboxNotificationKind;
  title: string;
  body: string;
  runId: string | null;
  automationId: string | null;
  approvalId: string | null;
  /** The task in the person's team this is about. */
  teamTaskId: string | null;
  sessionId: string | null;
  /** The surface the run's conversation lives on, to link to the right page. */
  sessionSurface: string | null;
  /** The bot whose routine this is about. */
  botId: string | null;
  /** The cloud agent whose run this is about. */
  cloudAgentId: string | null;
  read: boolean;
  createdAt: string;
};

type Recipient = {
  userId: string;
  organizationId: string;
  workspaceId: string;
};

export async function notify(
  recipient: Recipient,
  input: {
    kind: NotificationKind;
    title: string;
    body?: string;
    dedupeKey: string;
    runId?: string | null;
    automationId?: string | null;
    approvalId?: string | null;
    teamTaskId?: string | null;
  },
): Promise<boolean> {
  // True when this created the entry (false for a duplicate or a failure).
  const rows = await queryAs<{ id: string }>(
    recipient.userId,
    `insert into osirus.notifications
       (organization_id, workspace_id, user_id, kind, title, body, run_id,
        automation_id, approval_id, team_task_id, dedupe_key)
     values ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7::uuid, $8::uuid,
             $9::uuid, $10::uuid, $11)
     on conflict (user_id, dedupe_key) do nothing
     returning id`,
    [
      recipient.organizationId,
      recipient.workspaceId,
      recipient.userId,
      input.kind,
      input.title.slice(0, 200),
      (input.body ?? "").slice(0, 1000),
      input.runId ?? null,
      input.automationId ?? null,
      input.approvalId ?? null,
      input.teamTaskId ?? null,
      input.dedupeKey.slice(0, 200),
    ],
  ).catch(() => [] as { id: string }[]);
  return rows.length > 0;
}

export async function listNotifications(
  recipient: Recipient,
  limit = 100,
): Promise<NotificationView[]> {
  const rows = await queryAs<{
    id: string;
    kind: InboxNotificationKind;
    title: string;
    body: string;
    run_id: string | null;
    automation_id: string | null;
    approval_id: string | null;
    team_task_id: string | null;
    session_id: string | null;
    session_surface: string | null;
    bot_id: string | null;
    cloud_agent_id: string | null;
    read_at: Date | string | null;
    created_at: Date | string;
  }>(
    recipient.userId,
    `select n.id, n.kind, n.title, n.body, n.run_id, n.automation_id,
            n.approval_id, n.team_task_id,
            s.id as session_id, s.surface as session_surface,
            coalesce(a.agent_id, room.bot_id) as bot_id,
            case when room.session_id is null then c.id end as cloud_agent_id,
            n.read_at, n.created_at
       from osirus.notifications n
       left join osirus.runs r on r.id = n.run_id
       left join osirus.automations a
              on a.id = n.automation_id and a.agent_id is not null
       left join osirus.cloud_agents c on c.session_id = r.session_id
       -- What a bot wrote about its cloud agent is read in the bot's room,
       -- as long as there is one.
       left join lateral (
         select c.agent_id as bot_id, c.bot_session_id as session_id
          where n.kind = 'bot_message' and c.agent_id is not null
            and c.bot_session_id is not null
       ) room on true
       left join osirus.sessions s
              on s.id = coalesce(room.session_id, r.session_id, a.session_id)
      where n.user_id = $1::uuid and n.workspace_id = $2::uuid
        and n.kind <> all($4::text[])
      order by n.created_at desc
      limit $3`,
    [
      recipient.userId,
      recipient.workspaceId,
      Math.min(Math.max(limit, 1), 200),
      [...OPERATOR_ONLY_KINDS],
    ],
  ).catch(() => []);
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    runId: row.run_id,
    automationId: row.automation_id,
    approvalId: row.approval_id,
    teamTaskId: row.team_task_id ?? null,
    sessionId: row.session_id,
    sessionSurface: row.session_surface ?? null,
    botId: row.bot_id ?? null,
    cloudAgentId: row.cloud_agent_id ?? null,
    read: Boolean(row.read_at),
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

export async function markNotificationsRead(
  recipient: Recipient,
  ids: string[] | "all",
) {
  if (ids === "all") {
    await queryAs(
      recipient.userId,
      `update osirus.notifications set read_at = now()
        where user_id = $1::uuid and workspace_id = $2::uuid and read_at is null`,
      [recipient.userId, recipient.workspaceId],
    );
    return;
  }
  if (!ids.length) return;
  await queryAs(
    recipient.userId,
    `update osirus.notifications set read_at = now()
      where user_id = $1::uuid and id = any($2::uuid[]) and read_at is null`,
    [recipient.userId, ids],
  );
}

export type UnreadBotMessages = {
  /** The notifications opening the bot's room marks as read. */
  ids: string[];
  /** The thread the newest one is in. */
  sessionId: string | null;
};

/** What each bot wrote first and the person has not seen yet, by bot. */
export async function unreadBotMessages(
  recipient: Recipient,
): Promise<Map<string, UnreadBotMessages>> {
  const rows = await queryAs<{
    bot_id: string;
    ids: string[];
    session_id: string | null;
  }>(
    recipient.userId,
    `select wrote.bot_id,
            array_agg(n.id order by n.created_at desc) as ids,
            (array_agg(wrote.session_id order by n.created_at desc))[1]
              as session_id
       from osirus.notifications n
       left join osirus.automations a on a.id = n.automation_id
       left join osirus.runs r on r.id = n.run_id
       left join osirus.cloud_agents c on c.session_id = r.session_id
       cross join lateral (
         select coalesce(a.agent_id, c.agent_id) as bot_id,
                coalesce(a.session_id, c.bot_session_id) as session_id
       ) wrote
      where n.user_id = $1::uuid and n.workspace_id = $2::uuid
        and n.kind = 'bot_message' and n.read_at is null
        and wrote.bot_id is not null
      group by wrote.bot_id`,
    [recipient.userId, recipient.workspaceId],
  );
  return new Map(
    rows.map((row) => [
      row.bot_id,
      { ids: row.ids.slice(0, 100), sessionId: row.session_id },
    ]),
  );
}
