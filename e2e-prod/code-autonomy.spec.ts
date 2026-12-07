import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";

// Owner's report 2026-12-06: Code stopped when the page was left, said
// "gestoppt" or failed. This checks on production that an autonomous Code
// task (the demo project: a failing test to fix, no GitHub) keeps working
// after its page is left, and finishes on its own. While away the page
// polls nothing -- a poll would drive the run itself -- so the run's events
// with their times show what the server did alone. Manual runs only: it
// costs a sandbox and model calls.

test.skip(
  process.env.GITHUB_EVENT_NAME === "schedule",
  "manual only: it uses a sandbox and model calls",
);

const base = process.env.PROD_BASE_URL ?? "https://osirus-ai.com";
const runId = process.env.GITHUB_RUN_ID ?? `${Date.now()}`;
const attempt = process.env.GITHUB_RUN_ATTEMPT ?? "1";
const email = `code-${runId}-${attempt}@example.com`;
const password = randomBytes(24).toString("base64url");
const AWAY_MS = 10 * 60_000;
let signedUp = false;

// Deleting an account needs a sign-in from the last 15 minutes; this test
// runs longer, so it signs in again first.
test.afterAll(async ({ browser }) => {
  if (!signedUp) return;
  const page = await browser.newPage({ baseURL: base });
  try {
    await page.goto("/auth/sign-in");
    await page.locator('input[name="email"]').fill(email);
    await page.locator('input[name="password"]').fill(password);
    await page.getByRole("button", { name: "Anmelden", exact: true }).click();
    await page.waitForURL(/\/app(\/|$|\?)/, { timeout: 60_000 });
  } catch {
    // Deleting below reports what happened.
  }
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

test("an autonomous Code task keeps working after its page is left, and finishes", async ({
  page,
}) => {
  test.setTimeout(30 * 60_000);

  await page.goto("/auth/sign-up");
  await page.locator('input[name="name"]').fill("Code Prüfung");
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(password);
  await page.locator('input[name="birthDate"]').fill("1990-05-17");
  await page.locator("#accept-terms").check();
  await page.locator("#accept-privacy").check();
  await page.getByRole("button", { name: "Konto erstellen" }).click();
  await page.waitForURL(/\/app(\/|$|\?)/, { timeout: 60_000 });
  signedUp = true;
  const tour = page.getByRole("dialog");
  if (await tour.isVisible({ timeout: 10_000 }).catch(() => false))
    await tour.getByRole("button", { name: "Überspringen" }).click();

  await page.goto("/app/coding");
  await expect(async () => {
    await page
      .getByLabel("Repository")
      .selectOption({ label: "Demo-Projekt (ohne GitHub)" });
    await expect(page.getByLabel("Branch")).toHaveValue("main", {
      timeout: 2_000,
    });
  }).toPass({ timeout: 60_000 });
  const autonomous = page.getByRole("button", { name: "Autonom" });
  await autonomous.click();
  await expect(autonomous).toHaveAttribute("aria-pressed", "true");
  const startResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/runtime") &&
      response.request().method() === "POST",
    { timeout: 60_000 },
  );
  await page.getByRole("button", { name: "Starten", exact: true }).click();
  const started = await startResponse;
  const run = started.headers()["x-osirus-run-id"];
  const session = started.headers()["x-osirus-session-id"];
  expect(run, "the start answered with a run").toBeTruthy();
  console.log(`Run ${run} started at ${new Date().toISOString()}`);

  // Leave at once, for another page, and stay away without polling.
  await page.waitForTimeout(3_000);
  await page
    .getByRole("navigation", { name: "Hauptnavigation" })
    .getByRole("link", { name: "Bots" })
    .click();
  await page.waitForURL(/\/app\/agents/, { timeout: 30_000 });
  const leftAt = new Date();
  console.log(`Left the Code page at ${leftAt.toISOString()}`);
  await page.goto("about:blank");
  await page.waitForTimeout(AWAY_MS);
  console.log(`Back at ${new Date().toISOString()}`);

  // Back on the task: it must not have stopped, and it finishes.
  await page.goto(`/app/coding?session=${session}`);
  const done = page.locator('[aria-label="Lauf: Fertig"]');
  const ended = page.locator('[aria-label="Lauf: Nicht abgeschlossen"]');
  await expect(done.or(ended)).toBeVisible({ timeout: 12 * 60_000 });
  console.log(
    `Run ${run} ended at ${new Date().toISOString()}: ${(await done.count()) ? "Fertig" : "Nicht abgeschlossen"}`,
  );
  await expect(ended).toHaveCount(0);
  await expect(done).toBeVisible();
});
