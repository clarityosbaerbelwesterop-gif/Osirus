import { BotsHub } from "@/components/bots/bots-hub";
import { PageFrame } from "@/components/shell/page-frame";
import { weeklyUsage } from "@/lib/agents/hub";
import { botRole } from "@/lib/agents/role";
import {
  listAgents,
  listBotLastMessages,
  listGroupChats,
} from "@/lib/agents/store";
import { quotaStatusFor } from "@/lib/billing/enforce";
import { isOwnerUser } from "@/lib/gateway/owners";
import { unreadBotMessages } from "@/lib/product/notifications";
import { requireProductSession } from "@/lib/product/session";

export const dynamic = "force-dynamic";

async function loadHub() {
  const { identity } = await requireProductSession();
  const now = new Date();
  const [agents, groups, last, quota, owner, unread] = await Promise.all([
    listAgents(identity),
    listGroupChats(identity).catch(() => null),
    listBotLastMessages(identity).catch(() => null),
    quotaStatusFor(identity.userId, now).catch(() => null),
    isOwnerUser(identity.userId),
    unreadBotMessages(identity).catch(() => null),
  ]);
  return {
    agents,
    groups,
    last,
    unread,
    usage: weeklyUsage(quota, owner),
    now: now.getTime(),
  };
}

export default async function BotsPage() {
  const { agents, groups, last, unread, usage, now } = await loadHub();
  return (
    <PageFrame title="Bots" narrow>
      {(!groups || !last) && (
        <p className="form-error" role="alert">
          Einige Chats oder Nachrichten fehlen. Lade die Seite neu.
        </p>
      )}
      <BotsHub
        now={now}
        usage={usage}
        bots={agents.map((agent) => ({
          id: agent.id,
          name: agent.name,
          status: agent.status,
          role: botRole(agent.system_prompt),
          createdAt: new Date(agent.created_at).toISOString(),
          last: last?.get(agent.id),
          unread: unread?.get(agent.id),
        }))}
        groups={groups ?? []}
      />
    </PageFrame>
  );
}
