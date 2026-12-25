import "server-only";
import type { ProductIdentity } from "../auth/bootstrap";
import { endAllAccess } from "../connectors/oauth-tokens";
import { displayUrl } from "../connectors/mcp-store";
import { queryAs, querySystem } from "../db/client";
import { currentSubscription } from "../billing/store";

/** Subscription states that still bill or can bill again. */
export const LIVE_SUBSCRIPTION_STATUSES = new Set([
  "active",
  "trialing",
  "past_due",
  "unpaid",
  "incomplete",
  "paused",
]);

// GDPR self-service: a copy of everything Osirus holds about a person
// (Art. 15, portable as JSON under Art. 20) and deleting the account
// (Art. 17). Every read runs as the person, behind row-level security, so the
// export cannot contain anyone else's rows. Secrets (sealed tokens,
// embeddings) are left out: they are not personal data in readable form and
// handing out a sealed credential helps no one.

/**
 * How a table's rows are found: by the person's id ("self", "user"), by
 * their workspace ("workspace"), through the workspace's runs ("run", for
 * tables keyed only by run_id), or as the team the person is in ("team").
 */
type Scope = "workspace" | "user" | "self" | "run" | "team";

const EXPORT_TABLES: Array<{
  key: string;
  table: string;
  scope: Scope;
  /** Scope "user": the column that names the person, when not user_id. */
  column?: string;
  order?: string;
  /** Extra condition on the table's own columns (constant SQL). */
  filter?: string;
  /** Nothing but these columns: the rest of the row is about others. */
  only?: string[];
}> = [
  { key: "profile", table: "users", scope: "self" },
  {
    key: "conversations",
    table: "sessions",
    scope: "workspace",
    order: "created_at",
  },
  {
    key: "messages",
    table: "messages",
    scope: "workspace",
    order: "created_at",
  },
  { key: "runs", table: "runs", scope: "workspace", order: "created_at" },
  {
    key: "artifacts",
    table: "artifacts",
    scope: "workspace",
    order: "created_at",
  },
  {
    key: "approvals",
    table: "approvals",
    scope: "workspace",
    order: "created_at",
  },
  { key: "bots", table: "agents", scope: "workspace", order: "created_at" },
  {
    key: "cloudAgents",
    table: "cloud_agents",
    scope: "user",
    order: "created_at",
  },
  {
    key: "cloudAgentFiles",
    table: "cloud_agent_files",
    scope: "user",
    order: "created_at",
  },
  { key: "botNotes", table: "bot_notes", scope: "user" },
  {
    key: "liveSessions",
    table: "live_sessions",
    scope: "user",
    order: "created_at",
  },
  {
    key: "botMemories",
    table: "bot_memories",
    scope: "user",
    order: "created_at",
  },
  {
    key: "botMemoryOff",
    table: "bot_memory_off",
    scope: "user",
    order: "created_at",
  },
  {
    key: "botDocuments",
    table: "bot_documents",
    scope: "user",
    order: "created_at",
  },
  {
    key: "groupChats",
    table: "group_chats",
    scope: "workspace",
    order: "created_at",
  },
  {
    key: "groupChatMessages",
    table: "group_chat_messages",
    scope: "workspace",
    order: "created_at",
  },
  {
    key: "memory",
    table: "memory_items",
    scope: "workspace",
    order: "created_at",
  },
  { key: "memoryEntities", table: "memory_entities", scope: "workspace" },
  { key: "memorySummaries", table: "memory_summaries", scope: "workspace" },
  {
    key: "files",
    table: "attachments",
    scope: "workspace",
    order: "created_at",
  },
  { key: "fileText", table: "attachment_chunks", scope: "workspace" },
  { key: "sharedLinks", table: "chat_shares", scope: "workspace" },
  { key: "automations", table: "automations", scope: "workspace" },
  { key: "connections", table: "connector_installations", scope: "workspace" },
  { key: "mcpServers", table: "mcp_servers", scope: "workspace" },
  {
    key: "modelUsage",
    table: "model_calls",
    scope: "workspace",
    order: "created_at",
  },
  {
    key: "notifications",
    table: "notifications",
    scope: "user",
    order: "created_at",
  },
  // Audit 2026-11-17: the work itself (steps, their results, tool calls)
  // and the records about the person (security log, usage, memberships)
  // were missing from the copy.
  {
    key: "runSteps",
    table: "run_stages",
    scope: "run",
    order: "created_at",
  },
  {
    key: "runEvents",
    table: "run_events",
    scope: "run",
    order: "created_at",
    // What the person saw while the run worked; internal scheduling events
    // carry no personal data of their own.
    filter: "t.visibility = 'user'",
  },
  {
    key: "toolCalls",
    table: "tool_calls",
    scope: "workspace",
    order: "created_at",
  },
  { key: "reviews", table: "reviews", scope: "workspace", order: "created_at" },
  {
    key: "memoryRelations",
    table: "memory_relations",
    scope: "workspace",
  },
  {
    key: "groupChatMembers",
    table: "group_chat_members",
    scope: "workspace",
  },
  {
    key: "webhooks",
    table: "webhook_endpoints",
    scope: "workspace",
    order: "created_at",
  },
  {
    key: "webhookDeliveries",
    table: "webhook_deliveries",
    scope: "workspace",
    order: "received_at",
  },
  {
    key: "usageLedger",
    table: "usage_ledger",
    scope: "workspace",
    order: "occurred_at",
  },
  {
    key: "securityLog",
    table: "security_events",
    scope: "workspace",
    order: "created_at",
  },
  {
    key: "workspaceMemberships",
    table: "workspace_memberships",
    scope: "user",
  },
  {
    key: "organizationMemberships",
    table: "organization_memberships",
    scope: "user",
  },
  { key: "legalAcceptances", table: "legal_acceptances", scope: "user" },
  { key: "subscriptions", table: "billing_subscriptions", scope: "user" },
  { key: "billingCustomer", table: "billing_customers", scope: "user" },
  { key: "cancellations", table: "contract_cancellations", scope: "user" },
  // The team hub: the team, the person's own membership and what they did
  // there. What colleagues did is theirs, not part of this copy.
  { key: "team", table: "teams", scope: "team" },
  { key: "teamMembership", table: "team_members", scope: "user" },
  {
    key: "teamInvitations",
    table: "team_invitations",
    scope: "user",
    column: "invited_by",
    order: "created_at",
  },
  {
    key: "teamTasksCreated",
    table: "team_tasks",
    scope: "user",
    column: "created_by",
    order: "created_at",
  },
  {
    key: "teamTasksAssigned",
    table: "team_tasks",
    scope: "user",
    column: "assignee_id",
    order: "created_at",
  },
  // Their comments and changes, and what the AI wrote standing in for them.
  {
    key: "teamTaskEntries",
    table: "team_task_events",
    scope: "user",
    column: "actor_id",
    order: "position",
  },
  {
    key: "teamAbsences",
    table: "team_absences",
    scope: "user",
    order: "started_at",
  },
  // What they did for the team's customers: when and what, not whom it was
  // about. A customer is somebody else's data and the team's to take along
  // (teams/customer-export.ts), which is up to its lead and admins.
  {
    key: "teamCustomerEntries",
    table: "team_customer_events",
    scope: "user",
    column: "actor_id",
    order: "position",
    only: ["customer_id", "kind", "happened_on", "created_at"],
  },
  {
    key: "teamCustomersAssigned",
    table: "team_customers",
    scope: "user",
    column: "owner_id",
    order: "created_at",
    only: ["id"],
  },
  {
    key: "teamDealsAssigned",
    table: "team_deals",
    scope: "user",
    column: "owner_id",
    order: "created_at",
    only: ["id", "customer_id"],
  },
];

/** Columns that hold sealed secrets or vectors, never part of the copy. */
const WITHHELD = [
  "credential_reference",
  // The signing secret of a webhook, sealed; and a share link's token,
  // which grants read access to the chat: neither belongs in a file that
  // may travel further.
  "secret_sealed",
  "url_sealed",
  "token",
  "embedding",
  "network_hash",
  "token_hash",
  "secret_hash",
  "code_hash",
  // What cloud agents left behind, up to 100 MB: listed by name here, the
  // content is downloaded from the agent's page.
  "content_base64",
];

const ROW_LIMIT = 20_000;

/**
 * One table's rows as JSON, filtered by exactly one parameter: the user id
 * for "self" and "user", the workspace id for "workspace". (Postgres rejects
 * a statement that is handed a parameter it never uses.)
 */
export function exportStatement(entry: (typeof EXPORT_TABLES)[number]) {
  const scoped =
    entry.scope === "self"
      ? "t.id = $1::uuid"
      : entry.scope === "user"
        ? `t.${entry.column ?? "user_id"} = $1::uuid`
        : entry.scope === "run"
          ? "t.run_id in (select r.id from osirus.runs r where r.workspace_id = $1::uuid)"
          : entry.scope === "team"
            ? "t.id in (select m.team_id from osirus.team_members m where m.user_id = $1::uuid)"
            : "t.workspace_id = $1::uuid";
  const where = entry.filter ? `${scoped} and ${entry.filter}` : scoped;
  const row = entry.only
    ? `jsonb_build_object(${entry.only.map((column) => `'${column}', t.${column}`).join(", ")})`
    : `to_jsonb(t)${WITHHELD.map((column) => ` - '${column}'`).join("")}`;
  return `select coalesce(jsonb_agg(row_json), '[]'::jsonb) as rows
            from (select ${row} as row_json
                    from osirus.${entry.table} t
                   where ${where}
                   ${entry.order ? `order by t.${entry.order}` : ""}
                   limit ${ROW_LIMIT}) picked`;
}

/**
 * MCP server URLs often carry the server's API key (query, user info or a
 * path segment). The export promises no stored credentials, so they are
 * masked exactly as the connections page shows them.
 */
function maskUrls(key: string, rows: unknown[]) {
  if (key !== "mcpServers") return rows;
  return rows.map((row) =>
    row &&
    typeof row === "object" &&
    typeof (row as { url?: unknown }).url === "string"
      ? { ...row, url: displayUrl((row as { url: string }).url) }
      : row,
  );
}

export async function exportAccountData(identity: ProductIdentity) {
  const data: Record<string, unknown> = {};
  const skipped: string[] = [];
  for (const entry of EXPORT_TABLES) {
    try {
      const rows = await queryAs<{ rows: unknown[] }>(
        identity.userId,
        exportStatement(entry),
        [
          entry.scope === "workspace" || entry.scope === "run"
            ? identity.workspaceId
            : identity.userId,
        ],
      );
      data[entry.key] = maskUrls(entry.key, rows[0]?.rows ?? []);
    } catch (error) {
      // A table this deployment does not have yet; say so instead of failing.
      console.warn(
        "account.export table skipped",
        entry.table,
        error instanceof Error ? error.message.slice(0, 160) : "unknown",
      );
      skipped.push(entry.key);
    }
  }
  return {
    format: "osirus-account-export/1",
    exportedAt: new Date().toISOString(),
    legalBasis:
      "Auskunft und Datenübertragbarkeit nach Art. 15 und Art. 20 DSGVO.",
    note: "Gespeicherte Zugangsdaten (Tokens) liegen nur verschlüsselt vor und sind nicht enthalten. Rechnungen stellt Stripe aus und bewahrt sie auf. Die Dateien deiner Cloud Agents sind mit Namen aufgeführt; den Inhalt lädst du beim jeweiligen Agent herunter. Von deiner Arbeit an den Kunden eines Teams steht hier, wann du was getan hast. Die Angaben zu den Kunden selbst gehören dem Team; seine Leitung und Verwaltung laden sie unter „Kunden“ herunter.",
    ...(skipped.length ? { notAvailable: skipped } : {}),
    data,
  };
}

export class AccountDeletionBlocked extends Error {
  constructor(
    readonly code: "subscription_active" | "team_has_members",
    message: string,
  ) {
    super(message);
  }
}

/**
 * Delete the account. Every subscription that still bills (or can bill
 * again) is ended first, but only when the person said so explicitly;
 * otherwise the deletion stops and says why, so nobody loses a paid plan by
 * accident. When the subscriptions cannot be read, nothing is deleted: a
 * deleted account with a subscription still charging in Stripe could not be
 * stopped by its owner any more.
 */
/** Deleting needs a sign-in this recent (GitHub's "sudo mode", 15 min). */
export const REAUTH_WINDOW_MS = 15 * 60 * 1000;

/**
 * True when the session was opened recently enough to delete the account.
 * A session of unknown age counts as old: the person signs in again.
 */
export function recentlySignedIn(
  sessionCreatedAt: Date | string | null | undefined,
  now = Date.now(),
) {
  if (!sessionCreatedAt) return false;
  const at = new Date(sessionCreatedAt).getTime();
  return (
    Number.isFinite(at) && now - at <= REAUTH_WINDOW_MS && at <= now + 60_000
  );
}

/**
 * A team goes with the account of the person who leads it, and with it what
 * the others put there. So they are removed first, one by one and on
 * purpose; that is always possible, whatever state the team is in.
 */
async function assertLeadsNobody(userId: string) {
  const [team] = await querySystem<{ name: string; others: number }>(
    `select t.name,
            (select count(*)::int from osirus.team_members m
              where m.team_id = t.id and m.user_id <> t.owner_id) as others
       from osirus.teams t where t.owner_id = $1::uuid`,
    [userId],
  );
  if (team && team.others > 0)
    throw new AccountDeletionBlocked(
      "team_has_members",
      `Du leitest das Team „${team.name}“ mit ${team.others === 1 ? "einem weiteren Mitglied" : `${team.others} weiteren Mitgliedern`}. Mit deinem Konto wird auch das Team gelöscht. Entferne die anderen deshalb zuerst unter „Team“, dann kannst du dein Konto löschen.`,
    );
}

export async function deleteAccount(
  identity: ProductIdentity,
  options: { endSubscription: boolean },
  deps: {
    cancelSubscription?: (subscriptionId: string) => Promise<void>;
    /** All of the customer's subscriptions that still bill, from Stripe. */
    liveSubscriptions?: () => Promise<string[]>;
    /**
     * Removes the person's customer record at Stripe (name, e-mail, saved
     * payment methods). Invoices stay with Stripe under § 147 AO.
     */
    deleteCustomer?: () => Promise<void>;
  } = {},
) {
  await assertLeadsNobody(identity.userId);
  let live: string[];
  if (deps.liveSubscriptions) {
    live = await deps.liveSubscriptions();
  } else {
    // Without Stripe: the stored subscription is all there is to go by.
    const subscription = await currentSubscription(identity.userId);
    live =
      subscription && LIVE_SUBSCRIPTION_STATUSES.has(subscription.status)
        ? [subscription.stripe_subscription_id]
        : [];
  }
  if (live.length) {
    if (!options.endSubscription)
      throw new AccountDeletionBlocked(
        "subscription_active",
        "Du hast ein laufendes Abo. Bestätige, dass es mit dem Löschen sofort endet, oder kündige es zuerst.",
      );
    if (!deps.cancelSubscription) throw new Error("billing_not_configured");
    for (const id of live) await deps.cancelSubscription(id);
  }
  // Before the database rows go: the customer id is read from them. A
  // failure stops the deletion, so nothing is left half done.
  if (deps.deleteCustomer) await deps.deleteCustomer();
  // Services the person signed in to: their access ends there as well.
  await endAllAccess(identity.userId);
  // Workspace content first: organizations.created_by restricts the user row.
  await queryAs(
    identity.userId,
    `delete from osirus.organizations where created_by = $1::uuid`,
    [identity.userId],
  );
  // Then the sign-in itself; it cascades to sessions and osirus.users.
  await queryAs(identity.userId, `select osirus.delete_own_auth_user()`, []);
}
