import type {
  CloudAgentDetail,
  CloudAgentItem,
  CloudAgentList,
} from "@/lib/cloud-agents/types";
import { DEMO_REPOSITORY } from "@/lib/coding/demo-project";
import type { RunSnapshot } from "@/lib/runtime/types";
import { codingRunFixture, FIXTURE_IDS } from "./fixtures";

// Cloud agents in every state, for the preview surfaces and the browser
// tests, which answer the pages' calls with the same data.

const STATS_LIB = "https://github.com/osirus-demo/stats-lib";

const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const id = (number: number) =>
  `c10d0000-0000-4000-8000-${String(number).padStart(12, "0")}`;

export const CLOUD_AGENT_IDS = {
  waiting: id(1),
  working: id(2),
  starting: id(3),
  done: id(4),
  report: id(5),
  failed: id(6),
  stopped: id(7),
};

function item(patch: Partial<CloudAgentItem> & { id: string }): CloudAgentItem {
  return {
    title: "Cloud Agent",
    goal: "",
    kind: "task",
    repository: null,
    branch: null,
    status: "done",
    activity: null,
    startedBy: { bot: false },
    demo: false,
    archived: false,
    runId: null,
    startedAt: ago(10),
    endedAt: null,
    pullRequest: null,
    ...patch,
  };
}

const MEDIAN_GOAL =
  "median() liefert für Listen gerader Länge den falschen Wert. Behebe das, schreib einen Test dazu und lass alle Tests laufen.";

const waiting = () =>
  item({
    id: CLOUD_AGENT_IDS.waiting,
    title: "Median-Fehler in stats-lib beheben",
    goal: MEDIAN_GOAL,
    kind: "code",
    repository: STATS_LIB,
    branch: "main",
    status: "waiting",
    activity: "Branch zu GitHub pushen",
    runId: FIXTURE_IDS.codingRun,
    startedAt: ago(6),
  });

const done = () =>
  item({
    ...waiting(),
    id: CLOUD_AGENT_IDS.done,
    status: "done",
    activity:
      "Behoben. median() gab bei Listen gerader Länge den oberen mittleren Wert zurück; jetzt wird der Mittelwert der beiden mittleren Werte gebildet.",
    endedAt: ago(1),
    pullRequest: `${STATS_LIB}/pull/14`,
  });

const REPORT =
  "Anbieter B ist für fünf Personen am günstigsten: 9 € im Monat, Server in Frankfurt, 30 Tage Test.";

const report = () =>
  item({
    id: CLOUD_AGENT_IDS.report,
    title: "Passwortmanager für kleine Teams vergleichen",
    goal: "Vergleiche fünf Passwortmanager für kleine Teams und leg mir die Tabelle als CSV-Datei ab.",
    status: "done",
    activity: REPORT,
    runId: "3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a",
    startedAt: ago(95),
    endedAt: ago(83),
  });

/** A person's agents, one in each state; or none yet, on the free plan. */
export function cloudAgentsFixture(kind: "every" | "none"): CloudAgentList {
  if (kind === "none")
    return {
      agents: [],
      more: false,
      counts: { all: 0, active: 0, done: 0, archive: 0 },
      room: { atOnce: 1, atWork: 0, demo: true, demoFreeAt: null },
    };
  return {
    agents: [
      item({
        id: CLOUD_AGENT_IDS.starting,
        title: "Rechnungen aus 2025 nach Kunden auswerten",
        status: "starting",
        startedAt: ago(0.1),
      }),
      waiting(),
      item({
        id: CLOUD_AGENT_IDS.working,
        title: "Barrierefreiheit der Startseite prüfen",
        status: "working",
        activity: "Prüft die Kontraste der Überschriften",
        startedBy: {
          bot: true,
          id: "11111111-1111-4111-8111-111111111111",
          name: "Ada",
        },
        startedAt: ago(18),
      }),
      done(),
      report(),
      item({
        id: CLOUD_AGENT_IDS.failed,
        title: "Alte Abhängigkeiten im Shop aktualisieren und testen",
        kind: "code",
        repository: "https://github.com/osirus-demo/shop",
        branch: "main",
        status: "failed",
        activity:
          "Der Zugriff auf GitHub ist abgelaufen. Verbinde GitHub neu und starte noch einmal.",
        startedAt: ago(1_500),
        endedAt: ago(1_498),
      }),
      item({
        id: CLOUD_AGENT_IDS.stopped,
        title: "Fehlerhafte Tests im Demo-Projekt beheben",
        kind: "code",
        repository: DEMO_REPOSITORY,
        branch: "main",
        status: "stopped",
        activity: "rechnung.js gelesen",
        startedAt: ago(4_400),
        endedAt: ago(4_392),
      }),
    ],
    more: true,
    counts: { all: 61, active: 3, done: 58, archive: 4 },
    room: { atOnce: 5, atWork: 3, demo: false, demoFreeAt: null },
  };
}

const detail = (
  agent: CloudAgentItem,
  patch: Partial<CloudAgentDetail> = {},
): CloudAgentDetail => ({
  ...agent,
  sessionId: FIXTURE_IDS.session,
  messages: [],
  files: [],
  filesUntil: null,
  permission: "ask",
  model: null,
  effort: null,
  problem: null,
  ...patch,
});

/**
 * One agent with its latest run: at work and waiting for a yes, done in a
 * repository, or done on its own computer after a second message.
 */
export function cloudAgentFixture(state: "live" | "done" | "report"): {
  initial: CloudAgentDetail;
  initialRun: RunSnapshot | null;
} {
  if (state === "report") {
    const agent = report();
    const at = (minutes: number) => ({ createdAt: ago(minutes), runId: null });
    return {
      initial: detail(agent, {
        permission: "autonomous",
        messages: [
          { id: "r1", role: "user", content: agent.goal, ...at(140) },
          {
            id: "r2",
            role: "assistant",
            content:
              "Die Tabelle liegt bereit. Zwei Anbieter nennen ihre Preise erst auf Anfrage.",
            ...at(120),
          },
          {
            id: "r3",
            role: "user",
            content:
              "Nimm nur Anbieter mit Servern in der EU und sag mir, welcher am günstigsten ist.",
            ...at(95),
          },
          {
            id: "r4",
            role: "assistant",
            content: `${REPORT}\n\n| Anbieter | Preis im Monat | Server |\n| --- | --- | --- |\n| A | 14 € | Amsterdam |\n| B | 9 € | Frankfurt |\n| C | 12 € | Dublin |`,
            ...at(83),
          },
        ],
        files: [
          {
            id: "f1",
            path: "vergleich/passwortmanager-eu.csv",
            mediaType: "text/csv",
            bytes: 1_840,
            changes: false,
          },
          {
            id: "f2",
            path: "vergleich/quellen.md",
            mediaType: "text/markdown",
            bytes: 640,
            changes: false,
          },
        ],
        filesUntil: ago(-30 * 1_440),
      }),
      initialRun: null,
    };
  }
  const run = codingRunFixture(state === "live" ? "active" : "done");
  return {
    initial: detail(state === "live" ? waiting() : done(), {
      messages: run.messages.map((message) => ({
        ...message,
        content: message.role === "user" ? MEDIAN_GOAL : message.content,
        runId: message.role === "user" ? null : run.run.id,
      })),
    }),
    initialRun: run,
  };
}
