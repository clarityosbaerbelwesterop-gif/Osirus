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
// Optional: the model the task runs on, by its listed name (CODE_MODEL,
// e.g. "Kimi K3.1 Pro"). Empty lets Osirus choose. The owner's report of
// 2026-12-05 was a Kimi K3.1 Pro task: a chosen model is waited for on every
// decision (20-80 s each), so the run gets longer to finish.
const wanted = process.env.CODE_MODEL?.trim() ?? "";
const FINISH_MS = (wanted ? 30 : 12) * 60_000;
let signedUp = false;

/** "Kimi K3.1 Pro" and "moonshotai/kimi-k3.1-pro" read alike. */
function plain(text: string) {
  return text
    .toLowerCase()
    .replace(/[\s\-_/.:]+/g, " ")
    .trim();
}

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
  test.setTimeout((wanted ? 45 : 30) * 60_000);
  // The introduction opens by itself on the app pages until it is skipped,
  // sometimes a moment after a page loaded: live 2026-12-07 it opened over
  // the Code page and took every click for 30 minutes. Whenever it is in the
  // way, it is skipped.
  await page.addLocatorHandler(
    page.getByRole("button", { name: "Überspringen" }),
    async (skip) => {
      await skip.click();
    },
  );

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

  await page.goto("/app/coding");
  await expect(async () => {
    await page
      .getByLabel("Repository")
      .selectOption({ label: "Demo-Projekt (ohne GitHub)" });
    await expect(page.getByLabel("Branch")).toHaveValue("main", {
      timeout: 2_000,
    });
  }).toPass({ timeout: 60_000 });
  if (wanted) {
    await page.locator(".coding-model").getByRole("button").click();
    const picker = page.getByRole("dialog", { name: "Modell wählen" });
    await picker.getByRole("textbox").fill(wanted.split(/\s+/)[0]);
    const options = picker.getByRole("option");
    await expect(options.first()).toBeVisible({ timeout: 30_000 });
    const names = await options.allInnerTexts();
    const index = names.findIndex((name) =>
      plain(name).includes(plain(wanted)),
    );
    expect(
      index,
      `"${wanted}" is offered (${names.slice(0, 8).join(" | ")})`,
    ).toBeGreaterThanOrEqual(0);
    await options.nth(index).click();
    console.log(`Model chosen: ${names[index].replace(/\s+/g, " ")}`);
  }
  // One switch, three positions (Mit Freigabe | Änderungen erlauben | Autonom).
  await page
    .getByRole("radiogroup", { name: "Freigabe" })
    .getByText("Autonom", { exact: true })
    .click();
  await expect(page.getByRole("radio", { name: "Autonom" })).toBeChecked();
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
  const backAt = new Date();
  console.log(`Back at ${backAt.toISOString()}`);

  // Back on the task: it must not have stopped, and it finishes.
  await page.goto(`/app/coding?session=${session}`);
  const done = page.locator('[aria-label="Lauf: Fertig"]');
  const ended = page.locator('[aria-label="Lauf: Nicht abgeschlossen"]');
  await expect(done.or(ended)).toBeVisible({ timeout: FINISH_MS });
  console.log(
    `Run ${run} ended at ${new Date().toISOString()}: ${(await done.count()) ? "Fertig" : "Nicht abgeschlossen"}`,
  );
  await page.screenshot({
    path: "test-results-prod/evidence/code-autonomy-end.png",
    fullPage: true,
  });

  // The evidence, read before the account (and with it the run) is gone:
  // what the server did while nobody watched, and whether the work was real.
  const snapshot = (await (
    await page.request.get(`/api/runtime/${run}`)
  ).json()) as {
    run: {
      status: string;
      errorCode?: string | null;
      errorMessage?: string | null;
    };
    events: Array<{ type: string; summary: string; at: string }>;
  };
  const timeline = snapshot.events.map((event) => {
    const at = new Date(event.at).getTime();
    const when =
      at < leftAt.getTime()
        ? "before"
        : at < backAt.getTime()
          ? "away"
          : "after";
    return `${event.at} [${when}] ${event.type}: ${event.summary.slice(0, 120)}`;
  });
  console.log(
    [
      `Run status: ${snapshot.run.status}${snapshot.run.errorCode ? ` (${snapshot.run.errorCode}: ${snapshot.run.errorMessage ?? ""})` : ""}`,
      `Events while away: ${timeline.filter((line) => line.includes("[away]")).length} of ${timeline.length}`,
      ...timeline,
    ].join("\n"),
  );
  const types = snapshot.events.map((event) => event.type);
  // Live 2026-12-07: the demo workspace never opened and the run still
  // showed "Fertig" with an answer that asked for a ZIP file.
  expect(types, "the workspace opened").toContain("workspace.opened");
  expect(types, "the workspace never failed").not.toContain("workspace.failed");
  // The demo's failing test, fixed: the repository's own checks, run by the
  // server after the agent, not the model's word.
  expect
    .soft(types, "the repository's checks passed")
    .toContain("workspace.checks_passed");
  await expect(ended).toHaveCount(0);
  await expect(done).toBeVisible();
});
