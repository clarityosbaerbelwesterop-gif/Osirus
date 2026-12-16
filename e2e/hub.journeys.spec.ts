import { expect, test } from "@playwright/test";
import { mockApis, openSurface } from "./support";

const ada = "11111111-1111-4111-8111-111111111111";

for (const group of [false, true]) {
  test(`bot hub: network failure while creating a ${group ? "group" : "bot"} preserves the form`, async ({
    page,
  }) => {
    await mockApis(page);
    const errors: Error[] = [];
    page.on("pageerror", (error) => errors.push(error));
    await page.route(group ? "**/api/group-chats" : "**/api/agents", (route) =>
      route.abort(),
    );
    await openSurface(page, "agents");
    await page
      .getByRole("button", { name: group ? "Neuer Gruppenchat" : "Neuer Bot" })
      .click();
    const input = page.getByLabel(
      group ? "Titel des Gruppenchats" : "Name des Bots",
    );
    await input.fill("Cleo");
    const submit = page.getByRole("button", {
      name: group ? "Gruppenchat öffnen" : "Bot anlegen und chatten",
    });
    await submit.click();
    await expect(page.getByRole("form").getByRole("alert")).toBeVisible({
      timeout: 3000,
    });
    await expect(input).toHaveValue("Cleo");
    await expect(submit).toBeEnabled();
    expect(errors).toEqual([]);
  });
}

test("bot hub: search by role and member, then call a bot", async ({
  page,
}) => {
  await mockApis(page);
  await openSurface(page, "agents");
  const search = page.getByRole("searchbox", {
    name: "Bots und Gruppen suchen",
  });
  const group = page.getByRole("link", { name: /Launch-Team/ });
  await search.fill("software");
  await expect(group).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Ada anrufen" })).toHaveAttribute(
    "href",
    `/app/agents/${ada}?voice=1`,
  );
  await search.fill(" ADA ");
  await expect(group).toBeVisible();
  await search.fill("niemand");
  await expect(page.getByText("Keine Treffer")).toBeVisible();
  await page.getByRole("button", { name: "Suche löschen" }).click();
  await expect(group).toBeVisible();
});

test("bot hub: menu returns focus, edits and pauses a bot and confirms removal", async ({
  page,
}) => {
  await mockApis(page);
  const changes: unknown[] = [];
  await page.route(`**/api/agents/${ada}`, (route) => {
    const req = route.request();
    changes.push(req.method() === "DELETE" ? "DELETE" : req.postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await openSurface(page, "agents");
  const trigger = page.getByRole("button", { name: "Aktionen für Ada" });
  await trigger.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.getByRole("menuitem", { name: "Pausieren" }).click();
  await expect(page.getByRole("link", { name: /^Ada\s*:/ })).toContainText(
    "Pausiert",
  );
  await trigger.click();
  await page.getByRole("menuitem", { name: "Fortsetzen" }).click();
  await expect(page.getByRole("link", { name: "Ada anrufen" })).toBeVisible();
  await trigger.click();
  await page.getByRole("menuitem", { name: "Umbenennen" }).click();
  await page.getByLabel("Neuer Name für Ada").fill("Mira");
  await page.getByRole("button", { name: "Speichern" }).click();
  for (const accept of [false, true]) {
    await page.getByRole("button", { name: "Aktionen für Mira" }).click();
    page.once("dialog", (dialog) =>
      accept ? dialog.accept() : dialog.dismiss(),
    );
    await page.getByRole("menuitem", { name: "Löschen" }).click();
  }
  await expect(
    page.getByRole("button", { name: "Aktionen für Mira" }),
  ).toHaveCount(0);
  expect(changes).toEqual([
    { status: "paused" },
    { status: "active" },
    { name: "Mira" },
    "DELETE",
  ]);
});

test("bot hub: weekly usage leads to the plan and stays dismissed in the tab", async ({
  page,
}) => {
  await mockApis(page);
  await openSurface(page, "agents-usage");
  const banner = page.getByRole("region", { name: "Wochenlimit" });
  await expect(banner).toContainText("90 % deines Wochenlimits");
  await expect(banner.locator("time")).toBeVisible();
  await expect(banner.getByRole("link", { name: "Upgrade" })).toHaveAttribute(
    "href",
    "/app/settings#plan-heading",
  );
  await banner.getByRole("button", { name: "Hinweis schließen" }).click();
  await expect(banner).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole("searchbox", { name: "Bots und Gruppen suchen" }),
  ).toBeVisible();
  await expect(banner).toHaveCount(0);
});

test("bot hub: create the first bot from a suggested role", async ({
  page,
}) => {
  await mockApis(page);
  await openSurface(page, "agents-empty");
  await page.getByRole("button", { name: "Texter" }).click();
  await expect(page.getByLabel("Rolle des Bots")).toHaveValue("writer");
});
