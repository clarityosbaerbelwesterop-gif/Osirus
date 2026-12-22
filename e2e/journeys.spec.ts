import { expect, test } from "@playwright/test";
import type { RunSnapshot } from "../src/lib/runtime/types";
import { codingRunFixture } from "../src/app/ui-fixtures/fixtures";
import {
  FIXTURE_IDS,
  mockApis,
  openSurface,
  PREVIEW_URL,
  VIEWPORTS,
} from "./support";

// The six user journeys, end to end through the real components. Server
// behaviour behind each step is covered by the unit suites (runtime, approvals,
// MCP store and client, automations and notifications); here the API answers
// are fixed so the journeys test what the user sees and what the page sends.

test.use({ viewport: VIEWPORTS.desktop });

const RUN = "3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a";
const SESSION = "4e5f6a7b-8c9d-4e0f-9a1b-2c3d4e5f6a7b";
const QUESTION = "What does MVCC mean in Postgres?";
const ANSWER =
  "MVCC means **multi-version concurrency control**: readers see a snapshot and never block writers.";

function chatSnapshot(): RunSnapshot {
  const at = new Date().toISOString();
  return {
    run: {
      id: RUN,
      sessionId: SESSION,
      objective: QUESTION,
      status: "completed",
      cancelRequested: false,
      armId: "general",
    },
    stages: [],
    attempts: [],
    dependencies: [],
    artifacts: [],
    approvals: [],
    events: [],
    messages: [
      { id: "u1", role: "user", content: QUESTION, createdAt: at },
      { id: "a1", role: "assistant", content: ANSWER, createdAt: at },
    ],
  } as RunSnapshot;
}

const frame = (packet: unknown) => `data: ${JSON.stringify(packet)}\n\n`;

test("1. sign in, new chat, normal question, streamed answer", async ({
  page,
}) => {
  // Sign-in is the real page; the session behind it is not available in CI.
  await page.goto("/auth/sign-in");
  await expect(page.getByRole("heading", { name: "Anmelden" })).toBeVisible();

  let finished = false;
  await mockApis(page, {
    runSnapshot: () => (finished ? chatSnapshot() : null),
  });
  await page.route("**/api/runtime", (route) => {
    finished = true;
    return route.fulfill({
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "X-Osirus-Session-Id": SESSION,
        "X-Osirus-Run-Id": RUN,
      },
      body: [
        frame({ kind: "started", runId: RUN, sessionId: SESSION }),
        frame({
          kind: "event",
          event: {
            id: "e1",
            runId: RUN,
            sequence: 1,
            type: "capability.selected",
            visibility: "user",
            summary: "Answering directly",
            at: new Date().toISOString(),
            data: {},
          },
        }),
        frame({ kind: "delta", runId: RUN, text: "MVCC means " }),
        frame({
          kind: "delta",
          runId: RUN,
          text: "multi-version concurrency control",
        }),
        frame({ kind: "done", runId: RUN, status: "completed" }),
      ].join(""),
    });
  });

  await openSurface(page, "chat-empty");
  await expect(page.getByText(/Wieder am Start/)).toBeVisible();
  const composer = page.getByRole("textbox", { name: "Nachricht an Osirus" });
  await composer.fill(QUESTION);
  await composer.press("Enter");

  await expect(page.getByText(QUESTION).first()).toBeVisible();
  await expect(
    page.getByText("readers see a snapshot and never block writers"),
  ).toBeVisible();
  await expect(
    page.locator("strong", { hasText: "multi-version concurrency control" }),
  ).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`session=${SESSION}`));
  await expect(
    page.getByRole("button", { name: "Neu erzeugen" }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Nachricht an Osirus" }),
  ).toBeEnabled();
});

test("2. research run: activity, citations and the source panel", async ({
  page,
}) => {
  await mockApis(page);
  await openSurface(page, "chat-research");

  // Citations in the answer point at footnotes that name the source.
  const citation = page.locator("sup a").first();
  await expect(citation).toBeVisible();
  await expect(
    page.getByText("pgvector README, HNSW indexing section."),
  ).toBeVisible();

  const toggle = page.getByRole("button", { name: "Laufdetails anzeigen" });
  if (await toggle.isVisible()) await toggle.click();
  const details = page.getByRole("complementary", { name: "Laufdetails" });

  await details.getByRole("tab", { name: "Lauf" }).click();
  await details.getByRole("tab", { name: "Aktivität" }).click();
  await expect(details.getByRole("listitem").first()).toBeVisible();

  await details.getByRole("tab", { name: "Wissen" }).click();
  // A group with a single view shows no second row of tabs.
  const sources = details.getByRole("tab", { name: "Quellen" });
  if (await sources.count()) await sources.click();
  const source = details.getByRole("link", {
    name: /pgvector: Open-source vector similarity search/,
  });
  await expect(source).toBeVisible();
  await expect(source).toHaveAttribute(
    "href",
    "https://github.com/pgvector/pgvector",
  );
  await expect(source).toHaveAttribute("rel", /noopener/);
  await expect(
    details.getByText("Qdrant applies payload filters during vector search."),
  ).toBeVisible();
});

test("3. coding: GitHub connection, workspace, files, diff, terminal, preview", async ({
  page,
}) => {
  await mockApis(page);
  await openSurface(page, "chat-coding");

  const composer = page.getByRole("textbox", { name: "Nachricht an Osirus" });
  const grantReads: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/connectors/github") grantReads.push(path);
  });
  await composer.fill(
    "Add a mode() function to https://github.com/osirus-demo/stats-lib",
  );
  await page.waitForTimeout(400);
  expect(grantReads).toEqual([]);
  await expect(page.getByText("GitHub: baerbel")).toHaveCount(0);

  const toggle = page.getByRole("button", { name: "Laufdetails anzeigen" });
  if (await toggle.isVisible()) await toggle.click();
  const details = page.getByRole("complementary", { name: "Laufdetails" });
  await details.getByRole("tab", { name: "Projekt" }).click();

  await details.getByRole("tab", { name: "Dateien" }).click();
  await expect(details.getByText("osirus/fix-median").first()).toBeVisible();
  await details.getByRole("button", { name: "src/median.ts" }).click();
  await expect(
    details.getByText("export function median(values: number[])"),
  ).toBeVisible();

  await details.getByRole("tab", { name: "Änderungen" }).click();
  await expect(
    details.getByText("+  return sorted.length % 2 === 0"),
  ).toBeVisible();

  await details.getByRole("tab", { name: "Terminal" }).click();
  await expect(details.getByText(/Tests\s+42 passed \(42\)/)).toBeVisible();

  await details.getByRole("tab", { name: "Vorschau" }).click();
  const preview = details.locator(
    "iframe[title='Vorschau des Arbeitsbereichs']",
  );
  await expect(preview).toHaveAttribute("src", PREVIEW_URL);
  await expect(preview).toHaveAttribute("sandbox", "allow-scripts allow-forms");
  await expect(
    page
      .frameLocator("iframe[title='Vorschau des Arbeitsbereichs']")
      .getByRole("heading", {
        name: "stats-lib demo",
      }),
  ).toBeVisible();
});

test("4. external write: approval card, approve, the run resumes", async ({
  page,
}) => {
  let decided = false;
  const log = await mockApis(page, {
    runSnapshot: () => codingRunFixture(decided ? "done" : "active"),
  });
  await openSurface(page, "chat-active");

  const card = page
    .getByRole("article", { name: /Branch zu GitHub pushen/ })
    .first();
  await expect(card).toBeVisible();
  await expect(card.getByText("Hohes Risiko")).toBeVisible();
  await expect(
    card.getByText("https://github.com/osirus-demo/stats-lib").first(),
  ).toBeVisible();

  await card.getByRole("button", { name: "Freigeben" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toBeVisible();
  decided = true;
  await confirm
    .getByRole("button", { name: "Freigeben und fortfahren" })
    .click();

  await expect(
    page.getByText("Mittelwert der beiden mittleren Werte gebildet"),
  ).toBeVisible();
  await expect(
    page.getByRole("article", { name: /Branch zu GitHub pushen/ }),
  ).toHaveCount(0);
  const decision = log.find((entry) => entry.path.includes("/approvals/"));
  expect(decision?.path).toBe(
    `/api/runtime/${FIXTURE_IDS.codingRun}/approvals/${FIXTURE_IDS.approval}`,
  );
  expect(decision?.body).toEqual({ decision: "approved" });
});

test("5. connect an MCP server, discover tools, inspect permissions", async ({
  page,
}) => {
  const log = await mockApis(page);
  await page.route("**/api/mcp/servers", (route) => {
    const body = route.request().postDataJSON() as { url: string };
    log.push({ method: "POST", path: "/api/mcp/servers", body });
    return route.fulfill(
      body.url.startsWith("https://")
        ? { status: 201, json: { ok: true } }
        : { status: 400, json: { error: "not_https" } },
    );
  });
  await openSurface(page, "connections");

  await page.getByRole("button", { name: "MCP-Server hinzufügen" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Team wiki");
  const url = page.getByRole("textbox", { name: "Server-URL" });
  await url.fill("http://wiki.example.com/mcp");
  await page.getByRole("button", { name: "Hinzufügen und testen" }).click();
  await expect(
    page.getByText("Die URL muss mit https:// beginnen."),
  ).toBeVisible();

  await url.fill("https://wiki.example.com/mcp");
  await page.getByRole("button", { name: "Hinzufügen und testen" }).click();
  await expect(
    page.getByRole("button", { name: "Hinzufügen und testen" }),
  ).toHaveCount(0);
  expect(
    log.filter((entry) => entry.path === "/api/mcp/servers").at(-1)?.body,
  ).toMatchObject({
    name: "Team wiki",
    url: "https://wiki.example.com/mcp",
  });

  await page
    .getByRole("button", { name: "Testen und Werkzeuge finden" })
    .first()
    .click();
  await expect
    .poll(() => log.some((entry) => entry.path.endsWith("/check")))
    .toBe(true);

  const docs = page.getByRole("article", { name: /^Docs search/ });
  await docs.getByText("Werkzeuge prüfen (3)").click();
  const create = docs.getByRole("combobox", {
    name: "Was Osirus mit create_page darf",
  });
  await expect(create).toHaveValue("off");
  await expect(docs.getByRole("button", { name: "Übernehmen" })).toBeDisabled();
  await create.selectOption("asks");
  await docs.getByRole("button", { name: "Übernehmen" }).click();
  await expect(docs.getByText("Gespeichert.")).toBeVisible();
  expect(log.find((entry) => entry.path.endsWith("/tools"))?.body).toEqual({
    tools: [
      expect.objectContaining({ use: "reads", seen: "a1" }),
      expect.objectContaining({ use: "off", seen: "b2" }),
      expect.objectContaining({ use: "asks", seen: "c3" }),
    ],
  });
});

test("5b. connect a service with a tap and take over what bots may do", async ({
  page,
}) => {
  const log = await mockApis(page);
  await page.route("**/api/mcp/oauth/start", (route) => {
    const body = route.request().postDataJSON() as { tile: string };
    log.push({ method: "POST", path: "/api/mcp/oauth/start", body });
    return body.tile === "notion"
      ? route.fulfill({ json: { url: "https://service.example/authorize" } })
      : route.fulfill({ status: 502, json: { error: "unreachable" } });
  });
  await page.route("https://service.example/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Anmelden</h1>" }),
  );
  await openSurface(page, "connections");

  // A service we have no app for says so and is no button.
  const tiles = page.getByRole("list", { name: "Dienste zum Verbinden" });
  await expect(
    tiles.getByRole("listitem").filter({ hasText: "Gmail" }),
  ).toContainText("Bald verfügbar");
  await expect(tiles.getByRole("button", { name: /Gmail/ })).toHaveCount(0);

  // Just connected: open, with a careful suggestion that is not in force yet.
  const linear = page.getByRole("article", { name: "Linear: Verbunden" });
  const may = (tool: string) =>
    linear.getByRole("combobox", { name: `Was Osirus mit ${tool} darf` });
  await expect(may("list_issues")).toHaveValue("reads");
  await expect(may("create_issue")).toHaveValue("asks");
  await expect(may("sync_all")).toHaveValue("off");
  await linear.getByRole("button", { name: "Übernehmen" }).click();
  await expect
    .poll(() => log.find((entry) => entry.path.endsWith("/tools"))?.body)
    .toEqual({
      tools: [
        expect.objectContaining({ use: "reads", seen: "d4" }),
        expect.objectContaining({ use: "asks", seen: "e5" }),
        expect.objectContaining({ use: "off", seen: "f6" }),
      ],
    });

  await tiles.getByRole("button", { name: /Jira und Confluence/ }).click();
  await expect(
    page.getByText("Der Dienst antwortet gerade nicht."),
  ).toBeVisible();
  await tiles.getByRole("button", { name: /Notion/ }).click();
  await expect(page).toHaveURL("https://service.example/authorize");
});

test("6. create an automation, run it in the background, see the notification", async ({
  page,
}) => {
  const log = await mockApis(page);
  await openSurface(page, "automations");

  await page.getByRole("button", { name: "Neue Automation" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Morning brief");
  await page
    .getByRole("textbox", { name: "Ziel" })
    .fill("Summarize yesterday's merged pull requests in stats-lib");
  await page.getByRole("button", { name: "Automation anlegen" }).click();
  await expect(
    page.getByRole("button", { name: "Automation anlegen" }),
  ).toHaveCount(0);
  const created = log.find((entry) => entry.path === "/api/automations");
  expect(created?.body).toMatchObject({
    name: "Morning brief",
    trigger: "schedule",
    schedule: { cadence: "weekdays" },
    policyPreset: "cautious",
    notifyOn: ["completed", "failed", "approval"],
  });

  await page.getByRole("button", { name: "Jetzt ausführen" }).first().click();
  await expect(
    page.getByText("Gestartet. Sie läuft im Hintergrund"),
  ).toBeVisible();
  expect(
    log.some((entry) => /\/api\/automations\/[^/]+\/run$/.test(entry.path)),
  ).toBe(true);

  await openSurface(page, "inbox");
  const item = page.getByRole("listitem").filter({
    hasText: "Abhängigkeiten werktags prüfen ist fertig",
  });
  await expect(item).toBeVisible();
  await item.getByRole("link", { name: "Öffnen" }).click();
  await expect
    .poll(() => log.find((entry) => entry.path === "/api/notifications")?.body)
    .toEqual({ read: ["i3"] });
});

test("7. attach a CSV, send it with the question, remove another file", async ({
  page,
}) => {
  const sent: unknown[] = [];
  await mockApis(page, { runSnapshot: () => chatSnapshot() });
  let uploads = 0;
  await page.route("**/api/attachments", (route) => {
    uploads += 1;
    return route.fulfill({
      status: 201,
      json: {
        attachment: {
          id:
            uploads === 1
              ? "7e1d4c2a-0b3f-4a5e-9c8d-1f2a3b4c5d6e"
              : "8f2e5d3b-1c4a-4b6f-8d9e-2a3b4c5d6e7f",
          filename: uploads === 1 ? "sales.csv" : "notes.txt",
          kind: uploads === 1 ? "csv" : "text",
          status: "parsed",
          note: null,
        },
      },
    });
  });
  await page.route("**/api/attachments/*", (route) =>
    route.fulfill({ status: 200, json: { deleted: true } }),
  );
  await page.route("**/api/runtime", (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "X-Osirus-Session-Id": SESSION,
        "X-Osirus-Run-Id": RUN,
      },
      body: [
        frame({ kind: "started", runId: RUN, sessionId: SESSION }),
        frame({ kind: "done", runId: RUN, status: "completed" }),
      ].join(""),
    });
  });

  await openSurface(page, "chat-empty");
  const picker = page.locator('input[type="file"]');
  await picker.setInputFiles({
    name: "sales.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("month,revenue\nJan,120\nFeb,150\n"),
  });
  await expect(page.getByText("sales.csv")).toBeVisible();
  await picker.setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("scratch"),
  });
  await page.getByRole("button", { name: "notes.txt entfernen" }).click();
  await expect(page.getByText("notes.txt")).toHaveCount(0);

  const composer = page.getByRole("textbox", { name: "Nachricht an Osirus" });
  await composer.fill("What was the revenue growth from January to February?");
  await composer.press("Enter");
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({
    attachmentIds: ["7e1d4c2a-0b3f-4a5e-9c8d-1f2a3b4c5d6e"],
  });
  // Sent files leave the composer.
  await expect(
    page.getByRole("list", { name: "Angehängte Dateien" }),
  ).toHaveCount(0);
});

test("8. a run that outlives its request is followed until it finishes", async ({
  page,
}) => {
  // The request slice ends while the run still works ("Continuing in the
  // background"). The page must keep polling -- the poll is also what
  // resumes the run on the server -- and show the answer when it lands.
  let polls = 0;
  const running = (): RunSnapshot => {
    const snapshot = chatSnapshot();
    snapshot.run.status = "running";
    snapshot.messages = snapshot.messages.slice(0, 1);
    return snapshot;
  };
  await mockApis(page, {
    runSnapshot: () => {
      polls += 1;
      return polls < 3 ? running() : chatSnapshot();
    },
  });
  await page.route("**/api/runtime", (route) =>
    route.fulfill({
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "X-Osirus-Session-Id": SESSION,
        "X-Osirus-Run-Id": RUN,
      },
      body: [
        frame({ kind: "started", runId: RUN, sessionId: SESSION }),
        frame({ kind: "done", runId: RUN, status: "running" }),
      ].join(""),
    }),
  );

  await openSurface(page, "chat-empty");
  const composer = page.getByRole("textbox", { name: "Nachricht an Osirus" });
  await composer.fill(QUESTION);
  await composer.press("Enter");

  await expect(
    page.getByText("readers see a snapshot and never block writers"),
  ).toBeVisible({ timeout: 15_000 });
  expect(polls).toBeGreaterThanOrEqual(3);
  await expect(composer).toBeEnabled();
  // Finished runs are not polled any further.
  const settled = polls;
  await page.waitForTimeout(2_500);
  expect(polls).toBe(settled);
});

test("coding surface lists repos from the connected grant and does not start without a branch", async ({
  page,
}) => {
  await mockApis(page);
  await openSurface(page, "coding");
  await expect(
    page.getByRole("option", { name: "osirus-demo/stats-lib" }),
  ).toBeAttached();
  await page.getByLabel("Repository").selectOption("osirus-demo/stats-lib");
  await page.getByLabel("Branch").selectOption("main");
  await expect(page.getByRole("button", { name: "Start" })).toBeEnabled();
  await expect(page.locator(".effort-motion")).toHaveCount(0);
});

test("coding surface without GitHub says so in German and links to Verbindungen", async ({
  page,
}) => {
  await mockApis(page);
  // Registered after mockApis, so this answer wins for the repos route.
  await page.route("**/api/connectors/github/repos", (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        error: "not_connected",
        message: "GitHub ist noch nicht verbunden.",
      }),
    }),
  );
  await openSurface(page, "coding");
  const alert = page
    .getByRole("alert")
    .filter({ hasText: "GitHub ist noch nicht verbunden." });
  await expect(alert).toBeVisible();
  await expect(
    alert.getByRole("link", { name: "GitHub verbinden" }),
  ).toHaveAttribute("href", "/app/connections");
  // Without GitHub the demo project is still there to try (2026-12-01).
  await expect(page.getByLabel("Repository")).toBeEnabled();
  await expect(page.getByRole("button", { name: "Start" })).toBeDisabled();
});

test("code: the demo project starts without GitHub and asks GitHub nothing", async ({
  page,
}) => {
  await mockApis(page);
  await page.route("**/api/connectors/github/repos", (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        error: "not_connected",
        message: "GitHub ist noch nicht verbunden.",
      }),
    }),
  );
  const branchCalls: string[] = [];
  await page.route("**/api/connectors/github/branches**", (route) => {
    branchCalls.push(route.request().url());
    return route.fulfill({ status: 500, body: "{}" });
  });
  let started: Record<string, unknown> | null = null;
  await page.route("**/api/runtime", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    started = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        error: "coding_not_started",
        message: "Test: angehalten",
      }),
    });
  });
  await openSurface(page, "coding");
  await page
    .getByLabel("Repository")
    .selectOption({ label: "Demo-Projekt (ohne GitHub)" });
  await expect(page.getByLabel("Branch")).toHaveValue("main");
  // The not-connected line gives way: the demo needs no GitHub.
  await expect(page.locator(".composer-error")).toHaveCount(0);
  const task = page.getByRole("textbox").filter({ hasText: "" }).last();
  await expect(task).toHaveValue(/Die Tests schlagen fehl/);
  const start = page.getByRole("button", { name: "Start" });
  await expect(start).toBeEnabled();
  await start.click();
  await expect.poll(() => started).not.toBeNull();
  expect(started).toMatchObject({
    surface: "coding",
    coding: { repository: "osirus:demo", branch: "main" },
  });
  expect(branchCalls).toEqual([]);
});

// Live 2026-12-02 (recording the trailer): the repository list answered "not
// connected" only after the demo project was chosen, and the late answer
// left "Starten" disabled for good.
test("code: a late GitHub answer does not stop the demo project", async ({
  page,
}) => {
  await mockApis(page);
  let release: () => void = () => undefined;
  const late = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/connectors/github/repos", async (route) => {
    await late;
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        ok: false,
        error: "not_connected",
        message: "GitHub ist noch nicht verbunden.",
      }),
    });
  });
  await openSurface(page, "coding");
  await page
    .getByLabel("Repository")
    .selectOption({ label: "Demo-Projekt (ohne GitHub)" });
  await expect(page.getByLabel("Branch")).toHaveValue("main");
  const answered = page.waitForResponse("**/api/connectors/github/repos");
  release();
  await answered;
  await expect(page.locator(".composer-error")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Starten", exact: true }),
  ).toBeEnabled();
  // A GitHub repository still needs GitHub.
  await page.getByLabel("Repository").selectOption({ value: "" });
  await expect(page.locator(".composer-error")).toContainText(
    "GitHub ist noch nicht verbunden.",
  );
});

// Owner's request 2026-12-06: Code works through a task on its own. Leaving
// the page used to stop the run (POST .../cancel on every link click).
test("code: an autonomous run keeps going when you leave the page", async ({
  page,
}) => {
  const snapshot = chatSnapshot();
  snapshot.run.status = "running";
  await mockApis(page, { runSnapshot: () => snapshot });
  const cancels: string[] = [];
  await page.route("**/api/runtime/*/cancel", (route) => {
    cancels.push(route.request().url());
    return route.fulfill({ status: 200, body: "{}" });
  });
  let started: Record<string, unknown> | null = null;
  await page.route("**/api/runtime", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    started = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "X-Osirus-Session-Id": SESSION,
        "X-Osirus-Run-Id": RUN,
      },
      body: [
        frame({ kind: "started", runId: RUN, sessionId: SESSION }),
        frame({ kind: "done", runId: RUN, status: "running" }),
      ].join(""),
    });
  });
  await openSurface(page, "coding");
  await page
    .getByLabel("Repository")
    .selectOption({ label: "Demo-Projekt (ohne GitHub)" });
  // One switch, three positions (Mit Freigabe | Änderungen erlauben | Autonom).
  await page
    .getByRole("radiogroup", { name: "Freigabe" })
    .getByText("Autonom", { exact: true })
    .click();
  await expect(page.getByRole("radio", { name: "Autonom" })).toBeChecked();
  await page.getByRole("button", { name: "Starten", exact: true }).click();
  await expect.poll(() => started).not.toBeNull();
  expect(started).toMatchObject({
    surface: "coding",
    coding: { repository: "osirus:demo", permission: "autonomous" },
  });
  // Leave for another page while the run works.
  await page
    .getByRole("navigation", { name: "Hauptnavigation" })
    .getByRole("link", { name: "Bots" })
    .click();
  // The old page cancelled on the click itself, before navigating.
  await page.waitForTimeout(800);
  expect(cancels).toEqual([]);
});

test("code: during a run the box is a message to Osirus, and Stopp ends the run", async ({
  page,
}) => {
  const snapshot = chatSnapshot();
  snapshot.run.status = "running";
  const log = await mockApis(page, { runSnapshot: () => snapshot });
  await page.route("**/api/runtime", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    return route.fulfill({
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "X-Osirus-Session-Id": SESSION,
        "X-Osirus-Run-Id": RUN,
      },
      body: [
        frame({ kind: "started", runId: RUN, sessionId: SESSION }),
        frame({ kind: "done", runId: RUN, status: "running" }),
      ].join(""),
    });
  });
  await openSurface(page, "coding");
  await page
    .getByLabel("Repository")
    .selectOption({ label: "Demo-Projekt (ohne GitHub)" });
  await page.getByRole("button", { name: "Starten", exact: true }).click();

  // The pickers step aside; the box takes a message for the next step.
  const box = page.getByRole("textbox", { name: "Nachricht an Osirus" });
  await expect(box).toBeVisible();
  await expect(page.getByLabel("Repository")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Starten" })).toHaveCount(0);
  await box.fill("Bitte auch die README anpassen");
  await box.press("Enter");
  await expect
    .poll(() => log.find((entry) => entry.path.endsWith("/notes"))?.body)
    .toEqual({ text: "Bitte auch die README anpassen" });
  await expect(
    page.getByText("Osirus liest deine Nachricht vor dem nächsten Schritt."),
  ).toBeVisible();
  await expect(box).toHaveValue("");

  // Only Stopp ends the run.
  expect(log.some((entry) => entry.path.endsWith("/cancel"))).toBe(false);
  await page.getByRole("button", { name: "Stopp" }).click();
  await expect
    .poll(() =>
      log.some(
        (entry) =>
          entry.method === "POST" &&
          entry.path === `/api/runtime/${RUN}/cancel`,
      ),
    )
    .toBe(true);
});

test("code: a session opened again shows its finished run and its mode", async ({
  page,
}) => {
  // Production 2026-12-07: an autonomous task finished while its page was
  // away; opened again, the page showed no run at all (nothing said it was
  // done) and "Fragen" instead of "Autonom".
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET" && request.url().includes("/api/runtime/"))
      reads.push(request.url());
  });
  await mockApis(page);
  await openSurface(page, "coding-returned");
  await expect(page.locator('[aria-label="Lauf: Fertig"]')).toBeVisible();
  await expect(page.getByRole("radio", { name: "Autonom" })).toBeChecked();
  // Shown once, not polled: the run is over.
  await page.waitForTimeout(2_500);
  expect(reads).toHaveLength(1);
});

test("work recommends a model, a reviewer and sub-agents", async ({ page }) => {
  await mockApis(page);
  await openSurface(page, "work");
  await expect(page.getByText("Klasse")).toBeVisible();
  await expect(page.getByText("Empfohlen").first()).toBeVisible();
  expect(await page.getByText("Empfohlen").count()).toBeGreaterThanOrEqual(3);
  await expect(
    page.getByText(/Platzhalter PLACEHOLDER_EXECUTOR_S/),
  ).toBeVisible();
  // No retired model name in the studio.
  await expect(page.getByText("ROUGE", { exact: true })).toHaveCount(0);
  const count = page.getByRole("spinbutton", { name: "Anzahl Subagents" });
  await count.fill("1");
  await expect(page.getByText("eigene Wahl")).toBeVisible();
});

test("bots: the team shows each bot's role, never its model, and opens its room", async ({
  page,
}) => {
  await mockApis(page);
  await openSurface(page, "agents");
  await expect(page.getByRole("button", { name: "Deploy" })).toHaveCount(0);
  await expect(page.getByText("Ada", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Software Engineer")).toBeVisible();
  await expect(page.getByText("glm-5.3-flash")).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: /^Ada\s*:\s*Chat öffnen/ }),
  ).toHaveAttribute("href", "/app/agents/11111111-1111-4111-8111-111111111111");
  // A group chat stays and is listed with its last message.
  const group = page.getByRole("link", { name: /Launch-Team/ });
  await expect(group).toHaveAttribute(
    "href",
    "/app/agents/groups/44444444-4444-4444-8444-444444444444",
  );
  await expect(group).toContainText("Drei Wettbewerber");
});

test("bots: a new group chat is created with the picked bots and opens", async ({
  page,
}) => {
  const log = await mockApis(page);
  await openSurface(page, "agents");
  await page.getByRole("button", { name: "Neuer Gruppenchat" }).click();
  await page.getByRole("button", { name: "Bea", pressed: true }).click();
  await page.getByRole("button", { name: "Gruppenchat öffnen" }).click();
  await page.waitForURL(/\/app\/agents\/groups\/66666666-/);
  const sent = log.find((entry) => entry.path === "/api/group-chats");
  expect(sent?.body).toMatchObject({
    title: "Team",
    agentIds: ["11111111-1111-4111-8111-111111111111"],
  });
});

test("bots: a bot's room talks only to that bot and keeps its conversations", async ({
  page,
}) => {
  const log = await mockApis(page);
  await openSurface(page, "agents-room");
  await expect(page.getByRole("heading", { name: "Ada" })).toBeVisible();
  await expect(page.getByText(/Software Engineer/).first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Code-Review für den Checkout" }),
  ).toBeVisible();
  const input = page.getByRole("textbox", { name: "Nachricht" });
  await expect(input).toHaveAttribute("placeholder", "Nachricht an Ada");
  await input.fill("Hallo");
  await input.press("Enter");
  await expect(page.getByText("Hallo! Wie kann ich helfen?")).toBeVisible();
  const sent = log.find((entry) => entry.path === "/api/chat/stream");
  expect(sent?.body).toMatchObject({
    message: "Hallo",
    botId: "11111111-1111-4111-8111-111111111111",
  });
  await expect(page).toHaveURL(
    /\/app\/agents\/11111111-1111-4111-8111-111111111111\?session=/,
  );
});

test("bots: a group chat keeps its thread; @Name and @alle choose who answers", async ({
  page,
}) => {
  const log = await mockApis(page);
  await openSurface(page, "agents-group");
  await expect(
    page.getByText("Drei Wettbewerber, eine klare Lücke"),
  ).toBeVisible();
  const message = page.getByRole("textbox", { name: "Nachricht" });
  await message.fill("@Ada bitte kurz antworten");
  await expect(page.getByText("Antwortet: Ada")).toBeVisible();
  await expect(page.getByText("Antwortet: Ada, Bea")).toHaveCount(0);
  await message.fill("@alle wie starten wir?");
  await expect(page.getByText("Antwortet: Ada, Bea")).toBeVisible();
  await message.press("Enter");
  await expect(page.getByText("Gern: zuerst die Freigaben.")).toBeVisible();
  const sent = log.find((entry) => entry.path.endsWith("/messages"));
  expect(sent?.body).toEqual({ content: "@alle wie starten wir?" });
});

test("history: every area is listed and can be filtered", async ({ page }) => {
  await mockApis(page);
  await openSurface(page, "history");
  await expect(page.getByRole("link", { name: /Launch-Team/ })).toBeVisible();
  await page.getByRole("button", { name: /^Aufträge/ }).click();
  await expect(
    page.getByRole("link", { name: /Release-Notes schreiben/ }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: /Launch-Team/ })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Alle Verläufe" }).first(),
  ).toBeVisible();
});

test("agents: an answer streams in, thinking shows its time, the thread joins the sidebar", async ({
  page,
}) => {
  const log = await mockApis(page);
  await openSurface(page, "agents-chat-empty");
  // Osirus picks the model: no picker, an "Auto" label.
  await expect(page.getByText("Auto", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /GPT-5/ })).toHaveCount(0);
  const input = page.getByRole("textbox", { name: "Nachricht" });
  await input.fill("Hallo");
  await input.press("Enter");
  await expect(page.getByText("Hallo! Wie kann ich helfen?")).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Gedacht für|Gedankengang/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Antwort kopieren" }),
  ).toBeVisible();
  await expect(page.locator(".ac-answered-by")).toHaveCount(0);
  await expect(page.getByText("Claude Sonnet 5.5")).toHaveCount(0);
  await expect(page.getByText(/Nemotron/)).toHaveCount(0);
  const sent = log.find((entry) => entry.path === "/api/chat/stream");
  expect(sent?.body).toMatchObject({ message: "Hallo", sessionId: null });
  expect(sent?.body).not.toHaveProperty("model");
  await expect(page.getByRole("link", { name: "Hallo" })).toBeVisible();
});

test("code: the model picker offers Auto and a catalog model", async ({
  page,
}) => {
  await mockApis(page);
  await openSurface(page, "coding");
  await expect(
    page.getByRole("button", { name: "Auto", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Auto", exact: true }).click();
  const search = page.getByPlaceholder(/Modelle durchsuchen/);
  await expect(search).toBeFocused();
  await search.fill("llama");
  await expect(
    page.getByRole("listbox", { name: "Modelle" }).getByRole("option"),
  ).toHaveCount(1);
  await search.press("Enter");
  await expect(
    page.getByRole("button", { name: /Llama 3\.3 70B Instruct/ }),
  ).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("button", { name: /Llama 3\.3 70B Instruct/ }),
  ).toBeVisible();
});

test("agents: a refused message explains why and offers a retry", async ({
  page,
}) => {
  await mockApis(page);
  await page.route("**/api/chat/stream", (route) =>
    route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({
        error: "model_not_in_plan",
        message: "Dieses Modell ist im Free-Plan nicht enthalten.",
      }),
    }),
  );
  await openSurface(page, "agents-chat-empty");
  const input = page.getByRole("textbox", { name: "Nachricht" });
  await input.fill("Hallo");
  await input.press("Enter");
  await expect(
    page.getByRole("alert").filter({ hasText: "Free-Plan" }),
  ).toContainText("nicht enthalten");
  await expect(
    page.getByRole("button", { name: "Erneut versuchen" }),
  ).toBeVisible();
});

test("agents: an answer with code can go to Code as a task", async ({
  page,
}) => {
  await mockApis(page);
  await openSurface(page, "agents-thread");
  // The Rouge Agent left the product (2026-11-30): no handoff to it.
  await expect(page.getByRole("button", { name: /Rouge/ })).toHaveCount(0);
  await page.getByRole("button", { name: "An Code" }).last().click();
  await page.waitForURL(/\/app\/coding\?new=1&task=/);
  const task = new URL(page.url()).searchParams.get("task") ?? "";
  expect(task).toContain("Aufgabe: Wie migriere ich eine Postgres Job-Queue");
  expect(task.length).toBeLessThanOrEqual(1500);
});

test("a past agent task is read-only and points to Agents and Code", async ({
  page,
}) => {
  await mockApis(page);
  await openSurface(page, "agent-archive");
  await expect(page.getByText("Schreibe die Release-Notes")).toBeVisible();
  const notice = page.getByRole("region", { name: "Früherer Auftrag" });
  await expect(notice).toContainText("nur zum Lesen");
  await expect(notice.getByRole("link", { name: "Zu Agents" })).toHaveAttribute(
    "href",
    "/app",
  );
  await expect(
    notice.getByRole("link", { name: "Code öffnen" }),
  ).toHaveAttribute("href", "/app/coding");
  await expect(
    page.getByRole("textbox", { name: "Nachricht an Osirus" }),
  ).toHaveCount(0);
  // Nothing in the navigation leads to the Rouge Agent any more.
  await expect(page.getByRole("link", { name: /Rouge/ })).toHaveCount(0);
});

test("tour: a new account is walked through every part and can start a first task", async ({
  page,
}) => {
  await mockApis(page);
  await openSurface(page, "tour");
  const tour = page.getByRole("dialog");
  await expect(tour).toBeVisible();
  await expect(
    tour.getByRole("heading", { name: "Willkommen bei Osirus, Bärbel" }),
  ).toBeVisible();
  await expect(tour.getByText("Schritt 1 von 7")).toBeVisible();
  // Focus is inside the dialog, and the keyboard drives it.
  await expect(tour.getByRole("button", { name: "Los geht's" })).toBeVisible();
  await tour.getByRole("button", { name: "Los geht's" }).click();
  const titles = [
    "Agents: einfach fragen",
    "Bots: deine Spezialisten",
    "Code: dein Entwickler",
    "Verbindungen: deine Werkzeuge",
    "Kontingent, Pläne und Sicherheit",
    "Leg los",
  ];
  for (const [index, title] of titles.entries()) {
    await expect(tour.getByRole("heading", { name: title })).toBeVisible();
    await expect(tour.getByText(`Schritt ${index + 2} von 7`)).toBeVisible();
    if (index < titles.length - 1)
      await tour.getByRole("button", { name: "Weiter" }).click();
  }
  // Back works, and the last step offers real first tasks.
  await tour.getByRole("button", { name: "Zurück" }).click();
  await expect(
    tour.getByRole("heading", { name: "Kontingent, Pläne und Sicherheit" }),
  ).toBeVisible();
  await tour.getByRole("button", { name: "Weiter" }).click();
  const ask = tour.getByRole("link", { name: /Eine Frage stellen/ });
  await expect(ask).toHaveAttribute("href", /^\/app\?prompt=/);
  await expect(
    tour.getByRole("link", { name: /Eine Recherche starten/ }),
  ).toHaveAttribute("href", /^\/app\?prompt=/);
  await tour.getByRole("button", { name: "Fertig" }).click();
  await expect(tour).toBeHidden();
});

test("tour: skipping closes it and Escape does too after a replay", async ({
  page,
}) => {
  await mockApis(page);
  await openSurface(page, "tour");
  const tour = page.getByRole("dialog");
  await tour.getByRole("button", { name: "Überspringen" }).click();
  await expect(tour).toBeHidden();
  await page.evaluate(() => window.dispatchEvent(new Event("osirus:tour")));
  await expect(tour).toBeVisible();
  await expect(tour.getByText("Schritt 1 von 7")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tour).toBeHidden();
});

test("agents: a file and the web go with the question, and the answer lists its sources", async ({
  page,
}) => {
  const log = await mockApis(page);
  await page.route("**/api/attachments", (route) =>
    route.fulfill({
      status: 201,
      json: {
        attachment: {
          id: "7b8c9d0e-1f2a-4b3c-9d4e-5f6a7b8c9d0e",
          status: "parsed",
          note: null,
        },
      },
    }),
  );
  await page.route("**/api/chat/stream", (route) => {
    log.push({
      method: "POST",
      path: "/api/chat/stream",
      body: route.request().postDataJSON(),
    });
    const frames = [
      {
        type: "start",
        sessionId: "8c9d0e1f-2a3b-4c4d-8e5f-6a7b8c9d0e1f",
        title: "Einwohner",
        created: true,
        cached: false,
      },
      {
        type: "sources",
        sources: [
          {
            n: 1,
            title: "Einwohner Berlin",
            url: "https://www.statistik-berlin.de/einwohner",
            domain: "statistik-berlin.de",
          },
        ],
      },
      { type: "text", text: "Berlin hat rund 3,88 Millionen Einwohner [1]." },
      { type: "done", messageId: null, latencyMs: 900 },
    ];
    return route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(""),
    });
  });
  await openSurface(page, "agents-chat-empty");
  await page.getByRole("button", { name: "Datei anhängen" }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: "staedte.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Stadt,Einwohner\nBerlin,3878100\n"),
  });
  const files = page.getByRole("list", {
    name: "Dateien für die nächste Nachricht",
  });
  await expect(files.getByText("staedte.csv")).toBeVisible();
  const web = page.getByRole("button", { name: "Web" });
  await web.click();
  await expect(web).toHaveAttribute("aria-pressed", "true");
  const input = page.getByRole("textbox", { name: "Nachricht" });
  await input.fill("Wie viele Einwohner hat Berlin?");
  await input.press("Enter");
  await expect(page.getByText(/rund 3,88 Millionen/)).toBeVisible();
  const sources = page.getByRole("region", { name: "Quellen" });
  await expect(
    sources.getByRole("link", { name: /Einwohner Berlin/ }),
  ).toHaveAttribute("href", "https://www.statistik-berlin.de/einwohner");
  await expect(
    page
      .getByRole("list", { name: "Angehängte Dateien" })
      .getByText("staedte.csv"),
  ).toBeVisible();
  const sent = log.find((entry) => entry.path === "/api/chat/stream");
  expect(sent?.body).toMatchObject({
    web: true,
    attachmentIds: ["7b8c9d0e-1f2a-4b3c-9d4e-5f6a7b8c9d0e"],
  });
  await expect(files).toHaveCount(0);
});

test("agents: a chat is shared as a read-only link and can be turned off", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await mockApis(page);
  let shared = false;
  const url = "https://osirus.test/s/AbCdEfGhIjKlMnOpQrStUvWxYz012345";
  await page.route("**/api/chat/threads/*/share", (route) => {
    const method = route.request().method();
    if (method === "POST") shared = true;
    if (method === "DELETE") shared = false;
    return route.fulfill({
      status: method === "POST" ? 201 : 200,
      json: shared
        ? { shared: true, url, sharedAt: "2026-10-26T15:00:00.000Z" }
        : { shared: false },
    });
  });
  await openSurface(page, "agents-thread");
  await page.getByRole("button", { name: "Chat teilen" }).click();
  const dialog = page.getByRole("dialog", { name: "Chat teilen" });
  await expect(dialog.getByText(/Spätere Nachrichten/)).toBeVisible();
  await dialog
    .getByRole("button", { name: "Link erstellen und kopieren" })
    .click();
  await expect(
    dialog.getByRole("textbox", { name: "Link zum geteilten Chat" }),
  ).toHaveValue(url);
  await expect(dialog.getByRole("button", { name: "Kopiert" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  await dialog.getByRole("button", { name: "Link deaktivieren" }).click();
  await expect(
    dialog.getByRole("button", { name: "Link erstellen und kopieren" }),
  ).toBeVisible();
});

test("code: a step opens to the change it made, and a command to its output", async ({
  page,
}) => {
  // Arrange
  await mockApis(page);
  const reads: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.includes("/steps/")) reads.push(path);
  });

  // Act: the live console's last step, then a command in the run details.
  await page.goto("/ui-fixtures/live-runs");
  const code = page.locator(".live-run").nth(1);
  const wrote = code
    .getByRole("list", { name: "Schritte von Code" })
    .getByText("Fehlenden Test für gerade Längen geschrieben");
  await wrote.click();

  // Assert: the written test as added lines, read once, kept on reopening.
  const change = code.getByRole("group", { name: "Änderung" });
  await expect(change).toContainText(
    "+    expect(median([1, 2, 3, 4])).toBe(2.5);",
  );
  await expect(change.locator('[data-kind="add"]').first()).toBeVisible();
  await wrote.click();
  await expect(change).toBeHidden();
  await wrote.click();
  await expect(change).toBeVisible();
  expect(reads).toEqual([
    `/api/runtime/${FIXTURE_IDS.codingRun}/steps/${FIXTURE_IDS.codingRun.slice(0, 8)}-e105`,
  ]);

  // Act: a finished run's activity, opened to its test command.
  await openSurface(page, "chat-coding");
  const toggle = page.getByRole("button", { name: "Laufdetails anzeigen" });
  if (await toggle.isVisible()) await toggle.click();
  const details = page.getByRole("complementary", { name: "Laufdetails" });
  await details.getByRole("tab", { name: "Lauf" }).click();
  await details.getByText("Tests ausgeführt: 42 bestanden").click();

  // Assert: the command, how it ended and the end of what it printed.
  await expect(details.locator(".trace-command code")).toHaveText("$ npm test");
  await expect(details.getByText("Exit 0")).toBeVisible();
  await expect(details.getByRole("group", { name: "Ausgabe" })).toContainText(
    /Tests\s+42 passed \(42\)/,
  );
  // A step without a trace stays a plain line.
  await expect(
    details.locator("summary").filter({ hasText: "src/median.ts gelesen" }),
  ).toHaveCount(0);
});

test("live runs: a task shows its orb; Code shows its console with steps, timing and task list", async ({
  page,
}) => {
  await mockApis(page);
  await page.goto("/ui-fixtures/live-runs");
  const runs = page.locator(".live-run");
  await expect(runs).toHaveCount(2);
  const task = runs.nth(0);
  await expect(task).toHaveAttribute("data-kind", "agent");
  await expect(task.locator(".orb")).toHaveCount(1);
  await expect(task.getByRole("status")).toHaveText(
    "Denise nach dem Deployment gefragt",
  );
  await expect(
    task.getByText("Florian nach dem Datenmodell gefragt"),
  ).toBeVisible();
  await expect(task.getByText(/Osirus · seit/)).toBeVisible();
  // Code: the console (2026-11-30). Every step is a row with its kind,
  // finished ones with their time; between steps the model is thinking.
  const code = runs.nth(1);
  await expect(code).toHaveAttribute("data-kind", "coding");
  await expect(code).toHaveClass(/code-console/);
  await expect(code.locator(".cc-spark")).toHaveCount(1);
  await expect(code.getByRole("status")).toHaveText(
    /^(Überlegt|Wägt ab|Plant den nächsten Schritt|Liest sich ein|Formt die Lösung|Prüft die Idee|Feilt|Verknüpft)$/,
  );
  const steps = code.getByRole("list", { name: "Schritte von Code" });
  const wrote = steps.getByRole("listitem").filter({
    hasText: "Fehlenden Test für gerade Längen geschrieben",
  });
  await expect(wrote.locator(".cc-kind")).toHaveText("Schreiben");
  await expect(
    steps
      .getByRole("listitem")
      .filter({ hasText: "src/median.ts gelesen" })
      .locator(".cc-kind"),
  ).toHaveText("Lesen");
  // Fixed runtime lines read in German, not as internal event names.
  await expect(
    code.getByText("Arbeitsumgebung bereit: osirus-demo/stats-lib"),
  ).toBeVisible();
  // Its own task list: two done, one in progress, the next one named.
  const todos = code.getByRole("list", { name: "Aufgabenliste von Code" });
  await expect(todos.getByRole("listitem")).toHaveCount(5);
  await expect(todos.locator('[data-state="done"]')).toHaveCount(2);
  await expect(todos.locator('[data-state="current"]')).toHaveText(
    /Test für gerade Längen schreiben/,
  );
  await expect(code.getByText("Als Nächstes: Tests ausführen")).toBeVisible();
  await expect(code.getByText(/2 von 5 Aufgaben/)).toBeVisible();
  await expect(page.locator(".effort-motion")).toHaveCount(0);
});
