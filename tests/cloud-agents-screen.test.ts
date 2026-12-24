import { createElement, type FunctionComponent, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  cloudAgentFixture,
  cloudAgentsFixture,
} from "../src/app/ui-fixtures/cloud-agents-fixtures";
import { shellFixture } from "../src/app/ui-fixtures/fixtures";
import { CloudAgentView } from "../src/components/cloud-agents/cloud-agent-view";
import { CloudAgentsHome } from "../src/components/cloud-agents/cloud-agents-home";
import {
  ShellProvider,
  type ShellData,
} from "../src/components/shell/shell-context";
import {
  CLOUD_AGENT_STATUS,
  type CloudAgentDetail,
  type CloudAgentList,
} from "../src/lib/cloud-agents/types";

// The two Cloud Agents pages as the server sends them, before any script
// runs. What happens on a click is in e2e/cloud-agents.journeys.spec.ts.

const Shell = ShellProvider as FunctionComponent<{ data: ShellData }>;
const page = (content: ReactNode) =>
  renderToStaticMarkup(createElement(Shell, { data: shellFixture() }, content));

const home = (initial: CloudAgentList, view: "all" | "archive" = "all") =>
  page(createElement(CloudAgentsHome, { view, initial }));

const detail = (
  state: "live" | "done" | "report",
  patch: Partial<CloudAgentDetail> = {},
) => {
  const { initial, initialRun } = cloudAgentFixture(state);
  return page(
    createElement(CloudAgentView, {
      initial: { ...initial, ...patch },
      initialRun: patch.runId === null ? null : initialRun,
    }),
  );
};

describe("the list of cloud agents", () => {
  it("shows an agent in every state, with its own page and what it needs", () => {
    const list = cloudAgentsFixture("every");
    const html = home(list);

    for (const agent of list.agents) {
      expect(html).toContain(`href="/app/cloud/${agent.id}"`);
      expect(html).toContain(CLOUD_AGENT_STATUS[agent.status].label);
    }
    expect(html).toContain("Gestartet von Ada");
    expect(html).toContain("3 von 5 arbeiten");
  });

  it("puts only an agent that is over into the archive", () => {
    const html = home(cloudAgentsFixture("every"));

    expect(html).toContain(
      "Passwortmanager für kleine Teams vergleichen archivieren",
    );
    expect(html).not.toContain(
      "Barrierefreiheit der Startseite prüfen archivieren",
    );
  });

  it("labels the demo of the free plan and says what paid plans add", () => {
    const free = cloudAgentsFixture("none");
    const paid = cloudAgentsFixture("every");
    const used = {
      ...free,
      room: { ...free.room, demoFreeAt: "2026-12-25T08:30:00.000Z" },
    };

    expect(home(free)).toContain("probierst du einen Cloud Agent pro Tag aus");
    expect(home(free)).toContain('href="/app/settings#plan-heading"');
    expect(home(used)).toContain(
      "Die nächste Demo gibt es ab Freitag, 09:30 Uhr",
    );
    expect(home(paid)).not.toContain("Demo gibt es");
    expect(home(paid)).not.toContain("Pläne ansehen");
  });

  it("offers three examples only to somebody who has no agent yet", () => {
    const examples = 'aria-label="Beispiele"';

    expect(home(cloudAgentsFixture("none"))).toContain(examples);
    expect(
      home(cloudAgentsFixture("none")).match(/class="ca-example"/g),
    ).toHaveLength(3);
    expect(home(cloudAgentsFixture("every"))).not.toContain(examples);
  });

  it("says that a filter has nothing, and keeps the filters", () => {
    const every = cloudAgentsFixture("every");
    const html = home({ ...every, agents: [], more: false }, "archive");

    expect(html).toContain("Das Archiv ist leer.");
    expect(html).toContain('href="/app/cloud?view=active"');
  });
});

describe("the page of one cloud agent", () => {
  it("asks for the waiting approval first and can be stopped", () => {
    const html = detail("live");

    expect(html).toContain("Wartet auf deine Freigabe");
    expect(html.indexOf("Freigeben")).toBeGreaterThan(-1);
    expect(html.indexOf("Freigeben")).toBeLessThan(html.indexOf("cc-steps"));
    expect(html).toContain("Stoppen");
    expect(html).not.toContain("Archivieren");
    expect(html).not.toContain("ca-outcome");
  });

  it("shows the pull request and the changes of an agent that worked in a repository", () => {
    const html = detail("done");

    expect(html).toContain("https://github.com/osirus-demo/stats-lib/pull/14");
    expect(html).toContain("Pull Request #14 ansehen");
    expect(html).toContain("In Code öffnen");
    expect(html).toContain("Weiterarbeiten lassen");
    expect(html).not.toContain("Stoppen");
  });

  it("offers the files of an agent that worked on its own computer", () => {
    const { initial } = cloudAgentFixture("report");
    const html = detail("report");

    expect(html).toContain(
      `href="/api/cloud-agents/${initial.id}/files/${initial.files[0]!.id}" download`,
    );
    expect(html).toContain("Osirus bewahrt das bis");
    expect(html).not.toContain("In Code öffnen");
    expect(html).not.toContain("Pull Request");
  });

  it("says why a start failed and offers another try with the goal in sight", () => {
    const html = detail("report", {
      status: "failed",
      runId: null,
      sessionId: null,
      messages: [],
      files: [],
      problem: "Dein Kontingent ist aufgebraucht.",
    });

    expect(html).toContain("Vergleiche fünf Passwortmanager");
    expect(html).toContain("Dein Kontingent ist aufgebraucht.");
    expect(html).toContain("Noch einmal versuchen");
    expect(html).not.toContain("ca-outcome");
  });

  it("shows an agent on its way before it has a run", () => {
    const html = detail("live", {
      status: "starting",
      runId: null,
      sessionId: null,
      messages: [],
    });

    expect(html).toContain("Startet");
    expect(html).toContain("Dein Cloud Agent bekommt seinen Computer");
    expect(html).toContain("median() liefert für Listen gerader Länge");
  });
});
