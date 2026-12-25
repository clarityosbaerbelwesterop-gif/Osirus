import { EconomicsPanel } from "@/components/settings/economics-panel";
import { ModelKeys } from "@/components/settings/model-keys";
import { OwnKeys } from "@/components/settings/own-keys";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AgentsChat } from "@/components/agents-chat/agents-chat";
import { BotsHub } from "@/components/bots/bots-hub";
import { GroupRoom } from "@/components/bots/group-room";
import { HistoryBrowser } from "@/components/bots/history-browser";
import { ChatHub } from "@/components/chat/chat-hub";
import { PastTaskNotice } from "@/components/chat/past-task-notice";
import { WorkStudio } from "@/components/work/work-studio";
import { CodingSurface } from "@/components/coding/coding-surface";
import { AppShell } from "@/components/shell/app-shell";
import { ApprovalList } from "@/components/approvals/approval-list";
import { AutomationList } from "@/components/automations/automation-list";
import { ConnectionsSurface } from "../connections-surface";
import {
  cloudAgentFixture,
  cloudAgentRoomFixture,
  cloudAgentsFixture,
} from "../cloud-agents-fixtures";
import {
  CloudAgentsHomeSurface,
  CloudAgentSurface,
} from "../cloud-agents-surface";
import { InboxView } from "@/components/inbox/inbox-view";
import { IntelligenceLab } from "@/components/intelligence/lab";
import { AgentBehaviorSettings } from "@/components/settings/agent-behavior";
import { AppearanceSettings } from "@/components/settings/appearance";
import { ModelStatusTable } from "@/components/settings/model-status";
import { SettingsNav } from "@/components/settings/settings-nav";
import { PageFrame } from "@/components/shell/page-frame";
import { resolvePolicy } from "@/lib/policy/model";
import { approvalView } from "@/lib/ui/approval-view";
import { recommendWork } from "@/lib/work/recommend";
import { fixturesEnabled } from "@/lib/ui/fixtures-flag";
import {
  ago,
  approvalsFixture,
  automationsFixture,
  codingRunFixture,
  connectionsFixture,
  inboxFixture,
  intelligenceLabFixture,
  modelStatusFixture,
  researchRunFixture,
  shellFixture,
  liveRunFixture,
} from "../fixtures";
import { LiveFixture } from "../live";
import { LiveRunsFixture } from "../live-runs";
import { channelFixture } from "../channel-data";
import { ChannelFixture } from "../channel-surface";
import { isChannelSurface } from "../channel-surfaces";
import { TeamFixture } from "../team-surface";
import { isTeamSurface } from "../team-surfaces";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "UI fixture",
  robots: { index: false },
};

export default async function FixturePage({
  params,
}: {
  params: Promise<{ surface: string }>;
}) {
  if (!fixturesEnabled()) notFound();
  const { surface } = await params;
  const shell = shellFixture();
  const chat = (snapshot: ReturnType<typeof codingRunFixture> | null) => (
    <AppShell data={shell}>
      <ChatHub
        workspaceName={shell.workspaceName}
        initialSessionId={snapshot?.run.sessionId ?? null}
        initialMessages={snapshot?.messages ?? []}
        initialRunId={null}
        initialSnapshotRunId={null}
        initialSnapshot={snapshot}
        screenshotLayout={snapshot?.run.status === "waiting_for_approval"}
      />
    </AppShell>
  );

  const bots = [
    {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Ada",
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      name: "Research-Bot",
    },
  ];

  switch (surface) {
    case "agents-empty":
      return (
        <AppShell data={shell}>
          <PageFrame title="Bots" narrow>
            <BotsHub bots={[]} groups={[]} />
          </PageFrame>
        </AppShell>
      );
    case "agents-chat-empty":
      return (
        <AppShell data={shell}>
          <AgentsChat initialThread={null} bots={bots} greetingName="Bärbel" />
        </AppShell>
      );
    case "agent-archive":
      return (
        <AppShell data={shell}>
          <ChatHub
            kind="agent"
            titleFallback="Auftrag"
            workspaceName={shell.workspaceName}
            initialSessionId="55555555-5555-4555-8555-555555555555"
            initialMessages={[
              {
                id: "t1",
                role: "user",
                content: "Schreibe die Release-Notes für Version 2.4.",
              },
              {
                id: "t2",
                role: "assistant",
                content:
                  "**Version 2.4**\n\n- Fotos in Chat, Bots und Code\n- Antworten gehen nicht mehr verloren, wenn die App in den Hintergrund geht",
              },
            ]}
            initialRunId={null}
            initialSnapshotRunId={null}
            locked={<PastTaskNotice />}
          />
        </AppShell>
      );
    case "agents-thread":
      return (
        <AppShell data={shell}>
          <AgentsChat
            initialThread={{
              sessionId: "33333333-3333-4333-8333-333333333333",
              title: "Postgres Job-Queue migrieren",
              messages: [
                {
                  id: "m1",
                  role: "user",
                  content:
                    "Wie migriere ich eine Postgres Job-Queue von Polling auf LISTEN/NOTIFY, ohne Jobs zu verlieren?",
                },
                {
                  id: "m2",
                  role: "assistant",
                  modelName: "Nemotron 3 Ultra 550B A55b",
                  reasoning:
                    "Polling und Notify parallel betreiben, dann umschalten. Rückweg muss jederzeit möglich sein.",
                  content:
                    "**Kurz:** Beide Wege parallel betreiben, dann umschalten. Jeder Schritt ist umkehrbar.\n\n1. **Trigger anlegen**, der bei `INSERT` ein `NOTIFY jobs` sendet.\n2. **Worker hören zu** und pollen weiter alle 30 s als Sicherheitsnetz.\n3. **Polling-Intervall erhöhen**, sobald die Latenz stabil ist.\n\n```sql\ncreate function notify_job() returns trigger as $$\nbegin\n  perform pg_notify('jobs', new.id::text);\n  return new;\nend $$ language plpgsql;\n```\n\n| Schritt | Risiko | Rückweg |\n| --- | --- | --- |\n| Trigger | gering | `drop trigger` |\n| Listener | gering | Polling bleibt aktiv |",
                },
              ],
            }}
            bots={bots}
            greetingName="Bärbel"
          />
        </AppShell>
      );
    case "work":
      return (
        <AppShell data={shell}>
          <PageFrame
            title="Auftrag"
            lede="Zuerst die Aufgabe. Danach empfiehlt Osirus Modell, Prüfer und Subagents."
          >
            <WorkStudio
              initialRecommendation={recommendWork(
                "Erkläre MVCC in einem Satz.",
              )}
            />
          </PageFrame>
        </AppShell>
      );
    case "agents-usage":
    case "agents":
      return (
        <AppShell data={shell}>
          <PageFrame title="Bots" narrow>
            <BotsHub
              now={Date.parse(ago(0))}
              usage={
                surface === "agents-usage"
                  ? {
                      percent: 90,
                      upgradeAvailable: true,
                      fullAt: ago(-172_800_000),
                    }
                  : null
              }
              bots={[
                {
                  id: bots[0].id,
                  name: "Ada",
                  status: "active",
                  role: "Software Engineer",
                  last: {
                    role: "assistant",
                    content:
                      "Die Tests laufen. Soll ich den Pull Request vorbereiten?",
                    at: ago(240_000),
                  },
                },
                {
                  id: bots[1].id,
                  name: "Bea",
                  status: "active",
                  role: "Research Analyst",
                  unread: {
                    sessionId: "88888888-8888-4888-8888-888888888888",
                  },
                  last: {
                    role: "assistant",
                    content: "Zwei Anbieter haben heute ihre Preise geändert.",
                    at: ago(7_200_000),
                  },
                },
                {
                  id: "99999999-9999-4999-8999-999999999999",
                  name: "Noah",
                  status: "paused",
                  role: "Texter",
                  last: {
                    role: "assistant",
                    content: "Hier ist der neue Einstieg für den Newsletter.",
                    at: ago(172_800_000),
                  },
                },
              ]}
              groups={[
                {
                  id: "44444444-4444-4444-8444-444444444444",
                  title: "Launch-Team",
                  updatedAt: ago(3_600_000),
                  members: [
                    { id: bots[0].id, name: "Ada" },
                    { id: bots[1].id, name: "Bea" },
                  ],
                  messageCount: 3,
                  last: {
                    role: "agent",
                    agentId: bots[1].id,
                    content: "Drei Wettbewerber, eine klare Lücke.",
                  },
                },
              ]}
            />
          </PageFrame>
        </AppShell>
      );
    case "agents-room":
      return (
        <AppShell data={shell}>
          <AgentsChat
            initialThread={null}
            bots={bots}
            greetingName="Bärbel"
            room={{
              network: "internet",
              bot: bots[0],
              role: "Software Engineer",
              conversations: [
                {
                  id: "55555555-5555-4555-8555-555555555555",
                  title: "Code-Review für den Checkout",
                  updatedAt: ago(7_200_000),
                },
              ],
            }}
          />
        </AppShell>
      );
    case "agents-tool-card":
      // A bot's work on one message: two reads ran on their own, two
      // actions wait on one card.
      return (
        <AppShell data={shell}>
          <AgentsChat
            initialThread={{
              sessionId: "66666666-6666-4666-8666-666666666666",
              title: "Anna antworten",
              messages: [
                {
                  id: "t1",
                  role: "user",
                  content:
                    "Schau in mein Postfach und antworte Anna, dass Dienstag passt. Leg ihre Mail danach ab.",
                },
                {
                  id: "6f1e2d3c-4b5a-4968-8778-695a4b3c2d1e",
                  role: "assistant",
                  botId: bots[0].id,
                  content:
                    "Ich habe 2 Sachen nachgesehen. 2 Aktionen warten auf deine Freigabe.",
                  toolBundle: {
                    id: "0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d",
                    status: "pending",
                    steps: [
                      {
                        id: "s1",
                        label: "mail: Nachrichten suchen",
                        reason: "Annas letzte Mail finden.",
                        status: "done",
                        error: null,
                      },
                      {
                        id: "s2",
                        label: "kalender: Termine lesen",
                        reason: "Prüfen, ob Dienstag frei ist.",
                        status: "done",
                        error: null,
                      },
                    ],
                    actions: [
                      {
                        id: "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f",
                        label: "mail: Antwort senden",
                        arguments: {
                          to: "anna@example.com",
                          subject: "Re: Termin nächste Woche",
                          text: "Hallo Anna,\n\nDienstag um 10 Uhr passt mir gut. Bis dann!\n\nBärbel",
                        },
                        reason: "Anna zusagen, dass Dienstag passt.",
                        status: "pending",
                        error: null,
                      },
                      {
                        id: "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a",
                        label: "mail: Nachricht ablegen",
                        arguments: {
                          messageId: "msg-4711",
                          folder: "Erledigt",
                        },
                        reason: "Annas Mail danach ablegen.",
                        status: "pending",
                        error: null,
                      },
                    ],
                  },
                },
              ],
            }}
            bots={bots}
            greetingName="Bärbel"
            room={{
              network: "internet",
              bot: bots[0],
              role: "Assistenz",
              conversations: [],
            }}
          />
        </AppShell>
      );
    case "agents-routine":
      // The bot wrote first: its morning routine, with a reply that waits.
      return (
        <AppShell data={shell}>
          <AgentsChat
            initialThread={{
              sessionId: "88888888-8888-4888-8888-888888888888",
              title: "Morgen-Briefing",
              messages: [
                {
                  id: "7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d",
                  role: "assistant",
                  botId: bots[0].id,
                  routine: {
                    name: "Morgen-Briefing",
                    question: "Routine „Morgen-Briefing“: Lies meine Mails.",
                  },
                  content:
                    "**Dringend:** Anna braucht bis 12 Uhr eine Zusage für Dienstag. Die Antwort liegt unten bereit.\n\n**Termine heute**\n\n- 10:00 Team-Runde\n- 14:30 Telefonat mit dem Steuerbüro\n\nSonst kamen drei Newsletter.",
                  toolBundle: {
                    id: "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e",
                    status: "pending",
                    steps: [
                      {
                        id: "s1",
                        label: "mail: Nachrichten suchen",
                        reason: "Neue Mails seit gestern Abend.",
                        status: "done",
                        error: null,
                      },
                      {
                        id: "s2",
                        label: "kalender: Termine lesen",
                        reason: "Termine für heute.",
                        status: "done",
                        error: null,
                      },
                    ],
                    actions: [
                      {
                        id: "3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b",
                        label: "mail: Antwort senden",
                        arguments: {
                          to: "anna@example.com",
                          text: "Hallo Anna, Dienstag passt. Bis dann!",
                        },
                        reason: "Anna für Dienstag zusagen.",
                        status: "pending",
                        error: null,
                      },
                    ],
                  },
                },
              ],
            }}
            bots={bots}
            greetingName="Bärbel"
            room={{
              network: "internet",
              bot: bots[0],
              role: "Assistenz",
              conversations: [],
              unread: ["12121212-1212-4212-8212-121212121212"],
            }}
          />
        </AppShell>
      );
    case "agents-cloud-agent":
      return (
        <AppShell data={shell}>
          <AgentsChat
            initialThread={cloudAgentRoomFixture(bots[0].id)}
            bots={bots}
            greetingName="Bärbel"
            room={{
              network: "internet",
              bot: bots[0],
              role: "Assistenz",
              conversations: [],
            }}
          />
        </AppShell>
      );
    case "agents-group":
      return (
        <AppShell data={shell}>
          <GroupRoom
            group={{
              id: "44444444-4444-4444-8444-444444444444",
              title: "Launch-Team",
              members: [
                { id: bots[0].id, name: "Ada" },
                { id: bots[1].id, name: "Bea" },
              ],
            }}
            initialMessages={[
              {
                id: "g1",
                role: "user",
                agentId: null,
                content: "@Bea wer sind unsere Wettbewerber?",
                status: "stored",
                createdAt: ago(600_000),
              },
              {
                id: "g2",
                role: "agent",
                agentId: bots[1].id,
                content: "Drei Wettbewerber, eine klare Lücke: **Freigaben**.",
                status: "completed",
                createdAt: ago(590_000),
              },
            ]}
          />
        </AppShell>
      );
    case "history":
      return (
        <AppShell data={shell}>
          <PageFrame
            title="Verlauf"
            lede="Alles, was du mit Osirus besprochen hast."
          >
            <HistoryBrowser
              entries={[
                {
                  id: "h1",
                  title: "Postgres Job-Queue migrieren",
                  updatedAt: ago(300_000),
                  kind: "chat",
                  href: "/app?session=h1",
                  seeds: [],
                  detail: null,
                },
                {
                  id: "h2",
                  title: "Code-Review für den Checkout",
                  updatedAt: ago(7_200_000),
                  kind: "bot",
                  href: `/app/agents/${bots[0].id}?session=h2`,
                  seeds: [bots[0].id],
                  detail: "Ada",
                },
                {
                  id: "44444444-4444-4444-8444-444444444444",
                  title: "Launch-Team",
                  updatedAt: ago(90_000_000),
                  kind: "group",
                  href: "/app/agents/groups/44444444-4444-4444-8444-444444444444",
                  seeds: [bots[0].id, bots[1].id],
                  detail: "Ada, Bea",
                },
                {
                  id: "h4",
                  title: "Release-Notes schreiben",
                  updatedAt: ago(400_000_000),
                  kind: "task",
                  href: "/app/agent?session=h4",
                  seeds: [],
                  detail: null,
                },
              ]}
            />
          </PageFrame>
        </AppShell>
      );
    case "chat-empty":
      return chat(null);
    case "chat-active":
      return chat(codingRunFixture("active"));
    case "chat-coding":
      return chat(codingRunFixture("done"));
    case "coding":
      return (
        <AppShell data={shell}>
          <CodingSurface
            initialSessionId={null}
            initialMessages={[]}
            initialRunId={null}
            initialEffort={null}
            initialModel={null}
          />
        </AppShell>
      );
    case "coding-returned": {
      // A session opened again after its autonomous run finished.
      const done = codingRunFixture("done");
      return (
        <AppShell data={shell}>
          <CodingSurface
            initialSessionId={done.run.sessionId}
            initialMessages={done.messages}
            initialRunId={null}
            initialSnapshotRunId={done.run.id}
            initialEffort={null}
            initialModel={null}
            initialPermission="autonomous"
          />
        </AppShell>
      );
    }
    case "live-runs":
      return (
        <AppShell data={shell}>
          <LiveRunsFixture
            snapshots={[liveRunFixture("agent"), liveRunFixture("coding")]}
          />
        </AppShell>
      );
    case "live-start":
    case "live-demo":
    case "live-acting":
    case "live-approval":
    case "live-control":
    case "live-done":
      return (
        <AppShell data={shell}>
          <LiveFixture surface={surface} />
        </AppShell>
      );
    case "chat-research":
      return chat(researchRunFixture());
    case "connections": {
      const data = connectionsFixture();
      return (
        <AppShell data={shell}>
          <PageFrame
            title="Verbindungen"
            lede="Was Osirus in deinem Namen erreichen kann und ob jede Verbindung gerade funktioniert."
          >
            <ConnectionsSurface
              github={data.github}
              mcp={data.mcp}
              services={data.services}
              platforms={data.platforms}
              webhooks={data.webhooks}
            />
          </PageFrame>
        </AppShell>
      );
    }
    case "tour":
      return (
        <AppShell data={{ ...shell, tour: { open: true } }}>
          <PageFrame title="Agents">
            <p>Willkommen.</p>
          </PageFrame>
        </AppShell>
      );
    case "model-keys":
      return (
        <AppShell data={shell}>
          <PageFrame title="Einstellungen">
            <div className="settings">
              <SettingsNav />
              <div className="settings-body">
                <section className="card settings-group">
                  <div>
                    <h2>Modelldienste und Schlüssel</h2>
                    <p className="section-lede">
                      Ein hier gespeicherter Schlüssel wird beim Dienst geprüft,
                      versiegelt abgelegt und ist nach spätestens einer Minute
                      überall aktiv.
                    </p>
                  </div>
                  <ModelKeys
                    rows={[
                      {
                        id: "unorouter",
                        label: "UnoRouter",
                        envVar: "UNOROUTER_API_KEY_1",
                        saved: {
                          last4: "9f2c",
                          savedAt: "2026-01-01T08:00:00.000Z",
                          verified: true,
                        },
                        fromEnvironment: false,
                        ok: true,
                        models: 218,
                      },
                      {
                        id: "unorouter-access",
                        label: "UnoRouter-Kontozugang",
                        envVar: "UNOROUTER_ACCESS_TOKEN",
                        saved: null,
                        fromEnvironment: false,
                        ok: false,
                        models: null,
                      },
                      {
                        id: "openrouter",
                        label: "OpenRouter",
                        envVar: "OPENROUTER_API_KEY",
                        saved: null,
                        fromEnvironment: true,
                        ok: true,
                        models: 341,
                      },
                      {
                        id: "groq",
                        label: "Groq",
                        envVar: "GROQ_API_KEY",
                        saved: null,
                        fromEnvironment: false,
                        ok: false,
                        models: null,
                      },
                      {
                        id: "nvidia",
                        label: "NVIDIA",
                        envVar: "NVIDIA_API_KEY",
                        saved: null,
                        fromEnvironment: true,
                        ok: false,
                        models: 0,
                      },
                      {
                        id: "bytez",
                        label: "Bytez",
                        envVar: "BYTEZ_API_KEY",
                        saved: null,
                        fromEnvironment: false,
                        ok: false,
                        models: null,
                      },
                    ]}
                  />
                </section>
              </div>
            </div>
          </PageFrame>
        </AppShell>
      );
    case "own-keys":
      return (
        <AppShell data={shell}>
          <PageFrame title="Einstellungen">
            <div className="settings">
              <SettingsNav />
              <div className="settings-body">
                <section className="card settings-group">
                  <div>
                    <h2>Eigene Schlüssel</h2>
                    <p className="section-lede">
                      Hinterlege deinen eigenen API-Schlüssel, und Osirus
                      antwortet zuerst über ihn.
                    </p>
                  </div>
                  <OwnKeys
                    allowed
                    keys={[
                      {
                        provider: "own-openai",
                        label: "OpenAI",
                        last4: "A1b2",
                        createdAt: "2026-01-01T08:00:00.000Z",
                        verifiedAt: "2026-01-01T08:00:00.000Z",
                        lastUsedAt: null,
                      },
                    ]}
                  />
                </section>
              </div>
            </div>
          </PageFrame>
        </AppShell>
      );
    case "provider-budgets":
      return (
        <AppShell data={shell}>
          <PageFrame title="Einstellungen">
            <div className="settings">
              <SettingsNav />
              <div className="settings-body">
                <section className="card settings-group">
                  <h2>Wirtschaftlichkeit</h2>
                  <EconomicsPanel
                    modelShare={0.6}
                    data={{
                      unoRouterOnly: false,
                      plans: [
                        { plan: "pro", label: "Pro", count: 1, priceEur: 20 },
                      ],
                      revenueEur: 20,
                      netEur: 19.45,
                      modelBudgetEur: 11.67,
                      modelBudgetUsd: 13.13,
                      marginEur: 7.78,
                      credit: {
                        remainingUsd: 25,
                        totalUsd: 33,
                        usedUsd: 8,
                        checkedAt: 0,
                      },
                      spentWeekUsd: 2,
                      spentMonthUsd: 8,
                      daysLeft: 87,
                      savings: {
                        cachedAnswers: 4,
                        answersUsd: 0.1,
                        promptUsd: 0.03,
                        cachedInputTokens: 80,
                      },
                      topUp: { belowUsd: 5, amountUsd: 10 },
                      uno: {
                        credit: {
                          remainingUsd: 20,
                          totalUsd: 22,
                          usedUsd: 2,
                          checkedAt: 0,
                        },
                        daysLeft: 70,
                        spentWeekUsd: 2,
                        advice: {
                          plan: null,
                          monthlyUsd: 0,
                          savedMonthlyUsd: 0,
                        },
                      },
                      funding: {
                        mode: "manual",
                        shareCents: 1167,
                        transferredCents: 0,
                        owedCents: 1167,
                        failedCents: 0,
                        providers: {
                          unorouter: {
                            open: 583,
                            allocated: 583,
                            confirmed: 0,
                          },
                          openrouter: {
                            open: 584,
                            allocated: 584,
                            confirmed: 0,
                          },
                        },
                      },
                    }}
                  />
                </section>
              </div>
            </div>
          </PageFrame>
        </AppShell>
      );
    case "settings":
      return (
        <AppShell data={shell}>
          <PageFrame title="Einstellungen">
            <div className="settings">
              <SettingsNav />
              <div className="settings-body">
                <section
                  className="card settings-group"
                  aria-labelledby="agent-heading"
                >
                  <div>
                    <h2 id="agent-heading">Agentenverhalten</h2>
                    <p className="section-lede">
                      Was Osirus in diesem Arbeitsbereich selbst tun darf und
                      was immer deine Freigabe braucht.
                    </p>
                  </div>
                  <AgentBehaviorSettings policy={resolvePolicy("balanced")} />
                </section>
                <section
                  className="card settings-group"
                  aria-labelledby="models-heading"
                >
                  <div>
                    <h2 id="models-heading">Modellrollen</h2>
                    <p className="section-lede">
                      Status aus den Modellaufrufen dieses Arbeitsbereichs in
                      den letzten 24 Stunden. Osirus wechselt nie zu einem
                      anderen Modell, wenn eines ausfällt.
                    </p>
                  </div>
                  <ModelStatusTable roles={modelStatusFixture()} />
                </section>
                <section
                  className="card settings-group"
                  aria-labelledby="appearance-heading"
                >
                  <div>
                    <h2 id="appearance-heading">Darstellung</h2>
                  </div>
                  <AppearanceSettings />
                </section>
              </div>
            </div>
          </PageFrame>
        </AppShell>
      );
    case "approvals":
      return (
        <AppShell data={shell}>
          <PageFrame
            title="Freigaben"
            lede="Jede Aktion, über die Osirus dich entscheiden ließ, mit dem, was sie tun würde und wo. Jede Freigabe gilt für genau einen Aufruf."
          >
            <ApprovalList
              items={approvalsFixture().map((item) => ({
                view: approvalView(item.row),
                runId: item.row.run_id,
                href: `/app/coding?session=${item.sessionId}`,
                objective: item.objective,
              }))}
            />
          </PageFrame>
        </AppShell>
      );
    case "intelligence":
      return (
        <AppShell data={shell}>
          <PageFrame
            title="Intelligence Lab"
            lede="The Foundry: what it measured, what it is testing, what it kept and why. Internal; customers never see it."
          >
            <IntelligenceLab view={intelligenceLabFixture()} canRunNow />
          </PageFrame>
        </AppShell>
      );
    case "inbox":
      return (
        <AppShell data={shell}>
          <PageFrame
            title="Posteingang"
            lede="Nur, was auf dich wartet oder fertig wurde, während du weg warst."
          >
            <InboxView
              items={inboxFixture()}
              unreadIds={["i2", "i3"]}
              emptyTitle="Gerade wartet nichts auf dich."
            />
          </PageFrame>
        </AppShell>
      );
    case "automations":
      return (
        <AppShell data={shell}>
          <PageFrame
            title="Automationen"
            lede="Ziele, die von selbst laufen: nach Zeitplan oder wenn etwas passiert."
          >
            <AutomationList automations={automationsFixture()} />
          </PageFrame>
        </AppShell>
      );
    case "cloud-agents":
    case "cloud-agents-empty":
      return (
        <AppShell data={shell}>
          <CloudAgentsHomeSurface
            view="all"
            initial={cloudAgentsFixture(
              surface === "cloud-agents" ? "every" : "none",
            )}
          />
        </AppShell>
      );
    case "cloud-agent-live":
    case "cloud-agent-done":
    case "cloud-agent-report":
      return (
        <AppShell data={shell}>
          <CloudAgentSurface
            {...cloudAgentFixture(
              surface === "cloud-agent-live"
                ? "live"
                : surface === "cloud-agent-done"
                  ? "done"
                  : "report",
            )}
          />
        </AppShell>
      );
    default:
      if (isTeamSurface(surface))
        return (
          <AppShell data={shell}>
            <TeamFixture surface={surface} />
          </AppShell>
        );
      if (isChannelSurface(surface))
        return (
          <AppShell data={shell}>
            <ChannelFixture data={channelFixture(surface)} />
          </AppShell>
        );
      notFound();
  }
}
