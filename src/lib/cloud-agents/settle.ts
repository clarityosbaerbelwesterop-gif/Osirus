import "server-only";
import { displayBotName } from "@/lib/agents/bot-name";
import { queryAs, querySystem } from "@/lib/db/client";
import { notify } from "@/lib/product/notifications";
import { endedMessage } from "./for-bots";
import { outcomeText, type EndedRun } from "./outcome";

// A cloud agent's run is over: its person hears of it once, whoever closed
// the run -- the request that drove it, the page that polled it, the stop
// button or the scheduler. The end is told first and noted as told second,
// so a function cut between the two tells it again under the same key, which
// is one entry.
//
// An agent a bot started is told of in that bot's room, by the bot: its
// message is written in the statement that notes the end as told, so there is
// one or none. A further task the person gave it themselves is told of like
// any other, and so is one whose bot or room is gone.

type Owner = { userId: string; organizationId: string; workspaceId: string };

type EndedAgent = {
  id: string;
  title: string;
  status: EndedRun["status"];
  pull_request: string | null;
  files: number;
  answers: string[] | null;
  abandoned: string | null;
  room: { session: string; bot: string; name: string } | null;
};

/** Tell how this run ended; false when there is nothing (more) to tell. */
export async function settleCloudAgentRun(owner: Owner, runId: string) {
  const [agent] = await queryAs<EndedAgent>(
    owner.userId,
    `select c.id, c.title, r.status,
            -- Only a pull request this run delivered to, not an older one.
            (select k.state #>> '{delivery,url}' from osirus.checkpoints k
              where k.run_id = r.id
                and k.state #>> '{delivery,files}' is not null
              order by k.version desc limit 1) as pull_request,
            (select count(*)::int from osirus.cloud_agent_files f
              where f.run_id = r.id and f.role = 'file') as files,
            (select array_agg(m.content order by m.created_at, m.id)
               from osirus.messages m
              where m.run_id = r.id and m.role = 'assistant') as answers,
            (select e.summary from osirus.run_events e
              where e.run_id = r.id and e.type = 'run.abandoned'
              order by e.sequence desc limit 1) as abandoned,
            (select jsonb_build_object(
                      'session', s.id, 'bot', bot.id, 'name', bot.name)
               from osirus.agents bot
               join osirus.sessions s on s.id = c.bot_session_id
              where bot.id = c.agent_id and bot.status = 'active'
                and s.archived_at is null
                and c.reported_run_id is null) as room
       from osirus.cloud_agents c
       join osirus.runs r on r.id = c.run_id
      where c.run_id = $1::uuid and c.user_id = $2::uuid
        and c.reported_run_id is distinct from c.run_id
        and r.status in ('completed', 'failed', 'cancelled')`,
    [runId, owner.userId],
  );
  if (!agent) return false;
  let message: { session: string; content: string; metadata: string } | null =
    null;
  // Stopped by the person: they know.
  if (agent.status !== "cancelled" || agent.abandoned) {
    const text = outcomeText({
      status: agent.status,
      answers: agent.answers ?? [],
      failure:
        agent.status === "failed" ? await failureOf(owner.userId, runId) : null,
      abandoned: agent.abandoned,
      pullRequest: agent.pull_request,
      files: agent.files,
    });
    const done = agent.status === "completed";
    if (agent.room) {
      const { session, bot, name } = agent.room;
      message = {
        session,
        content: endedMessage({ ...agent, outcome: text }),
        metadata: JSON.stringify({
          surface: "ai",
          botId: bot,
          cloudAgent: { id: agent.id, title: agent.title },
        }),
      };
      await notify(owner, {
        kind: "bot_message",
        title: `${displayBotName(name)} hat dir geschrieben`,
        body: `Cloud Agent: ${agent.title}`,
        dedupeKey: `cloud-agent:${runId}`,
        runId,
      });
    } else
      await notify(owner, {
        kind: done ? "automation_completed" : "automation_failed",
        title: `Cloud Agent ${
          done
            ? "fertig"
            : agent.status === "failed"
              ? "fehlgeschlagen"
              : "beendet"
        }: ${agent.title}`,
        body: text,
        dedupeKey: `cloud-agent:${runId}`,
        runId,
      });
  }
  const told = await queryAs<{ id: string }>(
    owner.userId,
    `with told as (
       update osirus.cloud_agents set reported_run_id = $2::uuid
        where id = $1::uuid and run_id = $2::uuid
          and reported_run_id is distinct from $2::uuid
        returning id, organization_id, workspace_id
     ), room as (
       update osirus.sessions s set updated_at = now()
         from told where s.id = $3::uuid
        returning s.id
     ), message as (
       insert into osirus.messages
         (organization_id, workspace_id, session_id, run_id, role, content,
          metadata)
       select told.organization_id, told.workspace_id, room.id, null,
              'assistant', $4, $5::jsonb
         from told, room
     )
     select id from told`,
    [
      agent.id,
      runId,
      message?.session ?? null,
      message?.content ?? null,
      message?.metadata ?? null,
    ],
  );
  return told.length > 0;
}

async function failureOf(userId: string, runId: string) {
  const [{ RuntimeRepository }, { deriveRunView }] = await Promise.all([
    import("@/lib/runtime/repository"),
    import("@/lib/ui/run-view"),
  ]);
  return new RuntimeRepository(userId)
    .getSnapshot(runId)
    .then((snapshot) => deriveRunView(snapshot).failure?.message ?? null)
    .catch(() => null);
}

/**
 * The scheduler's part: ends nobody told of, because the function that would
 * have was gone, or because the scheduler closed the run itself. And a start
 * whose function was gone between the run and the agent's row: the agent
 * gets its run, or it would work on unseen.
 */
export async function settleEndedCloudAgents(limit = 10) {
  await querySystem(
    `with found as (
       update osirus.cloud_agents c
          set run_id = r.id, session_id = r.session_id, starting_since = null
         from osirus.runs r
        where c.starting_since < now() - interval '5 minutes'
          and r.workspace_id = c.workspace_id
          and r.requested_by = c.user_id
          and case when c.session_id is null
                then r.request_id = c.request_id::text
                else r.id = (select latest.id from osirus.runs latest
                              where latest.session_id = c.session_id
                              order by latest.created_at desc limit 1)
              end
       returning c.session_id
     )
     update osirus.sessions s set cloud_agent = true
       from found where s.id = found.session_id`,
  ).catch(() => undefined);
  const ended = await querySystem<{
    run_id: string;
    user_id: string;
    organization_id: string;
    workspace_id: string;
  }>(
    `select c.run_id, c.user_id, c.organization_id, c.workspace_id
       from osirus.cloud_agents c
       join osirus.runs r on r.id = c.run_id
      where c.run_id is not null
        and c.run_id is distinct from c.reported_run_id
        and r.status in ('completed', 'failed', 'cancelled')
      order by c.updated_at
      limit $1`,
    [limit],
  );
  let told = 0;
  for (const row of ended) {
    const settled = await settleCloudAgentRun(
      {
        userId: row.user_id,
        organizationId: row.organization_id,
        workspaceId: row.workspace_id,
      },
      row.run_id,
    ).catch(() => false);
    if (settled) told += 1;
  }
  return told;
}
