import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

// Cloud Agents and Osirus Live as a new account meets them, on production
// and with real models: a goal is handed over and the page left, and a
// browser in the cloud reads a page. Both are the free plan's demo, one a
// day per account, so every run has an account of its own and deletes it.

const base = process.env.PROD_BASE_URL ?? "https://osirus-ai.com";
const runId = process.env.GITHUB_RUN_ID ?? `${Date.now()}`;
const attempt = process.env.GITHUB_RUN_ATTEMPT ?? "1";
const email = `cloud-${runId}-${attempt}@example.com`;
const password = randomBytes(24).toString("base64url");
const seconds = (since: number) => Math.round((Date.now() - since) / 1000);

async function signIn(page: Page) {
  await page.goto("/auth/sign-in");
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(password);
  await page.getByRole("button", { name: "Anmelden", exact: true }).click();
  await page.waitForURL(/\/app(\/|$|\?)/, { timeout: 60_000 });
}

/** The introduction opens by itself until it is skipped. */
const skipIntroduction = (page: Page) =>
  page.addLocatorHandler(
    page.getByRole("button", { name: "Überspringen" }),
    (skip) => skip.click(),
  );

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage({ baseURL: base });
  await page.goto("/auth/sign-up");
  await page.locator('input[name="name"]').fill("Cloud Prüfung");
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(password);
  await page.locator('input[name="birthDate"]').fill("1990-05-17");
  await page.locator("#accept-terms").check();
  await page.locator("#accept-privacy").check();
  await page.getByRole("button", { name: "Konto erstellen" }).click();
  await page.waitForURL(/\/app(\/|$|\?)/, { timeout: 60_000 });
  await page.close();
});

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage({ baseURL: base });
  await signIn(page).catch(() => undefined);
  const response = await page.request
    .fetch("/api/account", {
      method: "DELETE",
      headers: { origin: base, "content-type": "application/json" },
      data: JSON.stringify({ confirm: "LÖSCHEN" }),
    })
    .catch(() => null);
  console.log(`Account delete: HTTP ${response?.status() ?? "unreachable"}`);
  await page.close();
});

test("a cloud agent finishes its work while the page is closed", async ({
  page,
}) => {
  test.setTimeout(12 * 60_000);
  await skipIntroduction(page);
  await signIn(page);
  await page.goto("/app/cloud");
  const box = page.getByRole("form", { name: "Neuer Cloud Agent" });
  await expect(async () => {
    await box
      .getByLabel("Ziel")
      .fill(
        "Lege die Datei quadrate.csv an: eine Kopfzeile zahl,quadrat und darunter die Zahlen 1 bis 20 mit ihrem Quadrat. Rechne mit einem Skript und prüfe die letzte Zeile.",
      );
    await expect(box.getByRole("button", { name: "Starten" })).toBeEnabled({
      timeout: 2_000,
    });
  }).toPass({ timeout: 60_000 });
  const answer = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/cloud-agents") &&
      response.request().method() === "POST",
  );
  await box.getByRole("button", { name: "Starten" }).click();
  const started = Date.now();
  const response = await answer;
  expect(response.status()).toBe(201);
  const { id } = (await response.json()) as { id: string };

  // Away: nothing of Osirus is open. Asking for the agent only reads.
  await page.goto("about:blank");
  let agent = { status: "", activity: null as string | null, files: [] };
  await expect
    .poll(
      async () => {
        const read = await page.request.get(`${base}/api/cloud-agents/${id}`);
        if (read.ok()) agent = (await read.json()).agent;
        return agent.status;
      },
      { timeout: 10 * 60_000, intervals: [10_000] },
    )
    .toMatch(/^(done|failed|stopped|waiting)$/);
  console.log(
    `Cloud agent: ${agent.status} after ${seconds(started)} s, files: ${
      agent.files.map((file: { path: string }) => file.path).join(", ") ||
      "none"
    }${agent.status === "done" ? "" : `; ${agent.activity}`}`,
  );
  expect(agent.status).toBe("done");

  if (!agent.files.length) {
    // What the run did, and whether its files come after its end.
    const { runId } = agent as unknown as { runId: string };
    const run = await page.request.get(`${base}/api/runtime/${runId}`);
    const { events = [], stages = [] } = run.ok() ? await run.json() : {};
    for (const { type, summary } of events)
      console.log(`  ${type}: ${String(summary).slice(0, 200)}`);
    for (const stage of stages)
      console.log(`  stage ${stage.key ?? stage.name}: ${stage.status}`);
    for (let at = 0; at < 9 && !agent.files.length; at++) {
      await new Promise((later) => setTimeout(later, 10_000));
      const read = await page.request.get(`${base}/api/cloud-agents/${id}`);
      if (read.ok()) agent = (await read.json()).agent;
    }
    console.log(
      `Cloud agent: ${agent.files.length} files ${seconds(started)} s after the start`,
    );
  }

  await page.goto(`/app/cloud/${id}`);
  await expect(page.getByText("quadrate.csv").first()).toBeVisible();
  const csv = agent.files.find((file: { path: string }) =>
    file.path.endsWith("quadrate.csv"),
  ) as { id: string } | undefined;
  expect(csv).toBeTruthy();
  const file = await page.request.get(
    `/api/cloud-agents/${id}/files/${csv!.id}`,
  );
  expect(await file.text()).toMatch(/20\s*[,;]\s*400/);
});

test("Osirus Live opens a page and says what it is for", async ({ page }) => {
  test.setTimeout(8 * 60_000);
  await skipIntroduction(page);
  await signIn(page);
  await page.goto("/app/live");
  await expect(async () => {
    await page
      .getByRole("textbox", { name: "Aufgabe", exact: true })
      .fill(
        "Öffne example.com und sag mir in einem Satz, wofür diese Seite da ist.",
      );
    await expect(
      page.getByRole("button", { name: "Starten", exact: true }),
    ).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  const started = Date.now();
  await page.getByRole("button", { name: "Starten", exact: true }).click();
  await expect(
    page.getByRole("img", { name: /^Bild des Cloud-Computers/ }),
  ).toBeVisible({ timeout: 90_000 });
  console.log(`Live: first picture after ${seconds(started)} s`);
  const result = page.locator(".lv-result");
  try {
    // Anything it waits for instead stands on a card: a page to read asks
    // for no decision, and a model that does not answer is an error.
    const waits = page.locator(".lv-side .lv-card").first();
    await expect(waits).toBeVisible({ timeout: 5 * 60_000 });
  } finally {
    // The session is this check's own; its words name no one.
    const text = await page.locator(".lv").innerText();
    console.log(
      `Live after ${seconds(started)} s: ${text.replace(/\s+/g, " ").slice(0, 900)}`,
    );
  }
  await expect(result).toContainText(/beispiel|dokumentation/i);
});
