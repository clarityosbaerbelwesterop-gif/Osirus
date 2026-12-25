import { expect, test, type Page } from "@playwright/test";
import {
  CLOUD_AGENT_IDS,
  cloudAgentFixture,
  cloudAgentsFixture,
} from "../src/app/ui-fixtures/cloud-agents-fixtures";
import {
  codingRunFixture,
  FIXTURE_IDS,
  liveRunFixture,
} from "../src/app/ui-fixtures/fixtures";
import type {
  CloudAgentDetail,
  CloudAgentList,
} from "../src/lib/cloud-agents/types";
import type { RunSnapshot } from "../src/lib/runtime/types";
import {
  type ApiLog,
  horizontalOverflow,
  mockApis,
  openSurface,
  VIEWPORTS,
} from "./support";

// Cloud agents from the person's side: hand a goal over, leave, follow it,
// give a yes, read what came of it, and go on.

type Refusal = { status: number; error: string; message: string };

/** What the server holds while one page is open, and what the page sent it. */
type Server = {
  list: CloudAgentList;
  agent: CloudAgentDetail;
  run: RunSnapshot;
  /** Answers the next write instead of the server. */
  refuse: Refusal | null;
  asked: ApiLog;
};

async function serve(page: Page, start: Partial<Server> = {}) {
  const server: Server = {
    list: cloudAgentsFixture("every"),
    agent: cloudAgentFixture("done").initial,
    run: codingRunFixture("done"),
    refuse: null,
    asked: [],
    ...start,
  };
  server.asked = await mockApis(page, { runSnapshot: () => server.run });
  await page.route("**/api/cloud-agents**", (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (request.method() === "GET")
      return route.fulfill({
        json: pathname.endsWith("/cloud-agents")
          ? server.list
          : { agent: server.agent },
      });
    server.asked.push({
      method: request.method(),
      path: pathname,
      body: request.postDataJSON(),
    });
    const refused = server.refuse;
    server.refuse = null;
    if (refused)
      return route.fulfill({
        status: refused.status,
        json: { error: refused.error, message: refused.message },
      });
    if (pathname.endsWith("/stop"))
      return route.fulfill({ json: { outcome: "stopped" } });
    return route.fulfill({
      status: request.method() === "POST" ? 201 : 200,
      json: { ok: true, id: CLOUD_AGENT_IDS.starting },
    });
  });
  return server;
}

const startBox = (page: Page) =>
  page.getByRole("form", { name: "Neuer Cloud Agent" });
const agents = (page: Page) => page.getByRole("list", { name: "Cloud Agents" });
const reply = (page: Page) =>
  page.getByRole("form", { name: "Nachricht an den Cloud Agent" });

/** A position of the permission switch: its label is what a person clicks. */
const allow = (page: Page, position: string) =>
  page
    .getByRole("radiogroup", { name: "Freigabe" })
    .getByText(position, { exact: true })
    .click();

test("an example goal starts an agent on its own computer", async ({
  page,
}) => {
  const server = await serve(page);
  await openSurface(page, "cloud-agents-empty");
  await expect(page.getByText("Demo", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Pläne ansehen" }),
  ).toHaveAttribute("href", "/app/settings#plan-heading");
  const box = startBox(page);
  await expect(box.getByRole("button", { name: "Starten" })).toBeDisabled();

  await page.getByRole("button", { name: /^Zahlen auswerten/ }).click();
  await expect(box.getByLabel("Ziel")).toHaveValue(/500 Bestellungen/);
  await expect(box.getByRole("radio", { name: "Autonom" })).toBeChecked();
  await box.getByRole("button", { name: "Starten" }).click();

  await expect(page.getByText("Dein Cloud Agent ist unterwegs.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Zuschauen" })).toHaveAttribute(
    "href",
    `/app/cloud/${CLOUD_AGENT_IDS.starting}`,
  );
  await expect(box.getByLabel("Ziel")).toHaveValue("");
  // The list is read at once: the new agent is in it.
  await expect(
    agents(page).getByRole("link", {
      name: "Rechnungen aus 2025 nach Kunden auswerten",
    }),
  ).toBeVisible();
  expect(server.asked).toMatchObject([
    {
      method: "POST",
      path: "/api/cloud-agents",
      body: { repository: null, permission: "autonomous", model: null },
    },
  ]);
});

test("work in a repository starts on its default branch and asks first", async ({
  page,
}) => {
  const server = await serve(page);
  await openSurface(page, "cloud-agents");
  const box = startBox(page);
  await box.getByLabel("Ziel").fill("Behebe den Fehler in median().");
  await box.getByLabel("Arbeitsort").selectOption("osirus-demo/stats-lib");
  await expect(box.getByLabel("Branch")).toHaveValue("main");
  await expect(box.getByRole("radio", { name: "Mit Freigabe" })).toBeChecked();
  await box.getByLabel("Branch").selectOption("dev");
  await box.getByRole("button", { name: "Starten" }).click();

  await expect(page.getByRole("link", { name: "Zuschauen" })).toBeVisible();
  expect(server.asked).toMatchObject([
    {
      path: "/api/cloud-agents",
      body: {
        goal: "Behebe den Fehler in median().",
        repository: {
          url: "https://github.com/osirus-demo/stats-lib",
          branch: "dev",
        },
        permission: "ask",
      },
    },
  ]);
});

test("a goal that names a repository offers to work there", async ({
  page,
}) => {
  await serve(page);
  await openSurface(page, "cloud-agents");
  const box = startBox(page);
  await box
    .getByLabel("Ziel")
    .fill("Schreib Tests für https://github.com/osirus-demo/stats-lib");
  await box.getByRole("button", { name: "Dort arbeiten" }).click();
  await expect(box.getByLabel("Arbeitsort")).toHaveValue(
    "https://github.com/osirus-demo/stats-lib",
  );
  await expect(box.getByRole("button", { name: "Dort arbeiten" })).toHaveCount(
    0,
  );
});

test("a refused start says why and keeps the goal", async ({ page }) => {
  const message =
    "Bei dir arbeiten gerade 5 Cloud Agents, mehr gehen in deinem Plan nicht gleichzeitig.";
  const server = await serve(page, {
    refuse: { status: 409, error: "too_many_at_once", message },
  });
  await openSurface(page, "cloud-agents");
  const box = startBox(page);
  await box.getByLabel("Ziel").fill("Vergleiche drei Anbieter.");
  await box.getByLabel("Ziel").press("ControlOrMeta+Enter");
  await expect(box.getByRole("alert")).toHaveText(message);
  await expect(box.getByLabel("Ziel")).toHaveValue("Vergleiche drei Anbieter.");

  await box.getByRole("button", { name: "Starten" }).click();
  await expect(page.getByRole("link", { name: "Zuschauen" })).toBeVisible();
  await expect(box.getByRole("alert")).toHaveCount(0);
  expect(server.asked).toHaveLength(2);
});

test("the list follows its agents without a reload", async ({ page }) => {
  const server = await serve(page);
  await openSurface(page, "cloud-agents");
  const row = agents(page)
    .getByRole("listitem")
    .filter({ hasText: "Barrierefreiheit der Startseite prüfen" });
  await expect(row.getByText("Läuft", { exact: true })).toBeVisible();
  await expect(row.getByText("Gestartet von Ada")).toBeVisible();

  server.list = {
    ...server.list,
    agents: server.list.agents.map((agent) =>
      agent.id === CLOUD_AGENT_IDS.working
        ? { ...agent, status: "done", activity: "Alle Kontraste passen." }
        : agent,
    ),
  };
  await expect(row.getByText("Fertig", { exact: true })).toBeVisible();
  await expect(row.getByText("Alle Kontraste passen.")).toBeVisible();
});

test("the filters are links, and an agent that is over goes to the archive", async ({
  page,
}) => {
  const server = await serve(page);
  await openSurface(page, "cloud-agents");
  const filters = page.getByRole("navigation", {
    name: "Cloud Agents filtern",
  });
  await expect(filters.getByRole("link", { name: /^Alle/ })).toHaveAttribute(
    "aria-current",
    "page",
  );
  for (const [name, view] of [
    ["Aktiv", "active"],
    ["Fertig", "done"],
    ["Archiv", "archive"],
  ])
    await expect(
      filters.getByRole("link", { name: new RegExp(`^${name}`) }),
    ).toHaveAttribute("href", `/app/cloud?view=${view}`);

  const title = "Passwortmanager für kleine Teams vergleichen";
  server.list = {
    ...server.list,
    agents: server.list.agents.filter((agent) => agent.title !== title),
  };
  await page.getByRole("button", { name: `${title} archivieren` }).click();
  await expect(agents(page).getByRole("link", { name: title })).toHaveCount(0);
  // One that still works has no such button.
  await expect(
    page.getByRole("button", {
      name: "Barrierefreiheit der Startseite prüfen archivieren",
    }),
  ).toHaveCount(0);
  expect(server.asked).toEqual([
    {
      method: "PATCH",
      path: `/api/cloud-agents/${CLOUD_AGENT_IDS.report}`,
      body: { archived: true },
    },
  ]);
});

test("a waiting agent gets its yes and comes back with the pull request", async ({
  page,
}) => {
  const server = await serve(page, { run: codingRunFixture("active") });
  await openSurface(page, "cloud-agent-live");
  const work = page.getByRole("region", { name: "Arbeit des Cloud Agents" });
  const card = work.getByRole("article", { name: /Branch zu GitHub pushen/ });
  await expect(card).toBeVisible();
  await expect(
    page.getByRole("link", { name: "In Code öffnen" }),
  ).toHaveAttribute("href", `/app/coding?session=${FIXTURE_IDS.session}`);
  await expect(
    page.getByRole("button", { name: "Archivieren", exact: true }),
  ).toHaveCount(0);

  server.run = liveRunFixture("coding");
  await card.getByRole("button", { name: "Freigeben" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Freigeben und fortfahren" })
    .click();
  await expect(card).toHaveCount(0);
  await expect(
    work.getByRole("list", { name: "Aufgabenliste von Cloud Agent" }),
  ).toBeVisible();
  expect(server.asked).toMatchObject([
    {
      path: `/api/runtime/${FIXTURE_IDS.codingRun}/approvals/${FIXTURE_IDS.approval}`,
      body: { decision: "approved" },
    },
  ]);

  server.run = codingRunFixture("done");
  const outcome = page.getByRole("region", { name: "Ergebnis" });
  await expect(
    outcome.getByRole("link", { name: /Pull Request #14/ }),
  ).toHaveAttribute("href", "https://github.com/osirus-demo/stats-lib/pull/14");
  await expect(page.getByRole("button", { name: "Stoppen" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Archivieren", exact: true }),
  ).toBeVisible();
});

test("a word reaches an agent at work, and a stop ends it", async ({
  page,
}) => {
  const server = await serve(page, { run: liveRunFixture("coding") });
  await openSurface(page, "cloud-agent-live");
  const box = reply(page);
  await box.getByLabel("Nachricht", { exact: true }).fill("Nimm vitest.");
  await box.getByLabel("Nachricht", { exact: true }).press("Enter");
  await expect(
    box.getByText("Er liest deine Nachricht vor dem nächsten Schritt."),
  ).toBeVisible();

  const { run } = server;
  server.run = { ...run, run: { ...run.run, status: "cancelled" } };
  server.agent = {
    ...cloudAgentFixture("live").initial,
    status: "stopped",
    files: [
      {
        id: "f1",
        path: "aenderungen.patch",
        mediaType: "text/x-diff",
        bytes: 1_200,
        changes: true,
      },
    ],
    filesUntil: new Date(Date.now() + 30 * 86_400_000).toISOString(),
  };
  await box.getByRole("button", { name: "Stoppen" }).click();
  await expect(
    page.getByText("Gestoppt", { exact: true }).first(),
  ).toBeVisible();
  // What it had changed so far is not lost.
  await expect(
    page.getByRole("link", { name: /Alle Änderungen als Patch/ }),
  ).toHaveAttribute(
    "href",
    `/api/cloud-agents/${CLOUD_AGENT_IDS.waiting}/files/f1`,
  );
  await expect(box.getByLabel("Nächste Aufgabe")).toBeVisible();
  expect(server.asked).toMatchObject([
    {
      path: `/api/runtime/${FIXTURE_IDS.codingRun}/notes`,
      body: { text: "Nimm vitest." },
    },
    { path: `/api/cloud-agents/${CLOUD_AGENT_IDS.waiting}/stop` },
  ]);
});

test("the next task goes on in the same conversation", async ({ page }) => {
  const server = await serve(page, { run: liveRunFixture("coding") });
  await openSurface(page, "cloud-agent-report");
  await expect(
    page
      .getByRole("list", { name: "Dateien" })
      .getByRole("link", { name: /passwortmanager-eu\.csv/ }),
  ).toBeVisible();

  const { initial } = cloudAgentFixture("report");
  server.agent = {
    ...initial,
    status: "starting",
    runId: FIXTURE_IDS.codingRun,
    files: [],
    messages: [
      ...initial.messages,
      {
        id: "next",
        role: "user",
        content: "Rechne es für zehn Personen.",
        createdAt: new Date().toISOString(),
        runId: null,
      },
    ],
  };
  const box = reply(page);
  await box.getByLabel("Nächste Aufgabe").fill("Rechne es für zehn Personen.");
  await allow(page, "Mit Freigabe");
  await box.getByRole("button", { name: "Weiterarbeiten lassen" }).click();

  await expect(
    page
      .getByRole("list", { name: "Unterhaltung" })
      .getByText("Rechne es für zehn Personen."),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Ergebnis" })).toHaveCount(0);
  await expect(box.getByRole("button", { name: "Stoppen" })).toBeEnabled();
  expect(server.asked).toMatchObject([
    {
      path: `/api/cloud-agents/${CLOUD_AGENT_IDS.report}/follow-up`,
      body: { text: "Rechne es für zehn Personen.", permission: "ask" },
    },
  ]);
});

test("an agent is renamed and put away on its own page", async ({ page }) => {
  const server = await serve(page);
  await openSurface(page, "cloud-agent-done");
  await page.getByRole("button", { name: "Umbenennen", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Median gerade Länge");
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Median gerade Länge" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Archivieren", exact: true }).click();
  await expect(page.getByText("Im Archiv", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Zurückholen", exact: true }).click();
  await expect(page.getByText("Im Archiv", { exact: true })).toHaveCount(0);
  expect(server.asked.map(({ body }) => body)).toEqual([
    { title: "Median gerade Länge" },
    { archived: true },
    { archived: false },
  ]);
});

test("the changes open file by file", async ({ page }) => {
  await serve(page);
  await openSurface(page, "cloud-agent-done");
  await page.getByText("Änderungen ansehen").click();
  const outcome = page.getByRole("region", { name: "Ergebnis" });
  await expect(outcome.getByText(/\d+ Datei(en)? geändert/)).toBeVisible();
  await expect(outcome.getByText("src/median.ts").first()).toBeVisible();
});

test("Cloud Agents stands between Code and Bots", async ({ page }) => {
  await serve(page);
  await openSurface(page, "cloud-agents");
  const names = await page
    .getByRole("navigation", { name: "Hauptnavigation" })
    .getByRole("link")
    .allInnerTexts();
  const at = names.findIndex((name) => name.trim() === "Cloud Agents");
  expect(names[at - 1]?.trim()).toBe("Code");
  expect(names[at + 1]?.trim()).toBe("Bots");
});

test.describe("on a phone", () => {
  test.use({ viewport: VIEWPORTS.phone });

  test("a goal is handed over and followed", async ({ page }) => {
    const server = await serve(page);
    await openSurface(page, "cloud-agents");
    const box = startBox(page);
    await box.getByLabel("Ziel").fill("Vergleiche drei Anbieter.");
    await box
      .getByLabel("Arbeitsort")
      .selectOption("https://github.com/osirus-demo/stats-lib");
    await expect(box.getByLabel("Branch")).toHaveValue("main");
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    await box.getByRole("button", { name: "Starten" }).click();
    await expect(page.getByRole("link", { name: "Zuschauen" })).toBeVisible();
    expect(server.asked).toHaveLength(1);
  });

  test("a waiting agent gets its yes", async ({ page }) => {
    const server = await serve(page, { run: codingRunFixture("active") });
    await openSurface(page, "cloud-agent-live");
    const card = page.getByRole("article", { name: /Branch zu GitHub pushen/ });
    await card.scrollIntoViewIfNeeded();
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    server.run = liveRunFixture("coding");
    await card.getByRole("button", { name: "Freigeben" }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Freigeben und fortfahren" })
      .click();
    await expect(card).toHaveCount(0);
    expect(server.asked).toHaveLength(1);
  });
});
