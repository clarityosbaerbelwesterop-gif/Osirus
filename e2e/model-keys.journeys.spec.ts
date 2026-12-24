import { expect, test } from "@playwright/test";

test("an owner saves a model-service key on a phone and sees it checked", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const sent: unknown[] = [];
  await page.route("**/api/owner/model-keys", async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({
      status: 201,
      json: {
        key: {
          service: "groq",
          last4: "WXYZ",
          savedAt: "2026-01-02T08:00:00.000Z",
          verifiedAt: "2026-01-02T08:00:00.000Z",
          models: 12,
        },
      },
    });
  });
  await page.goto("/ui-fixtures/model-keys");
  const panel = page.locator(".own-keys");
  await expect(panel).toBeVisible({ timeout: 3000 });
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  const groq = page.locator(".own-key", { hasText: "Groq" });
  await expect(groq.getByText("Kein Schlüssel")).toBeVisible();

  await groq
    .getByLabel("Schlüssel für Groq", { exact: true })
    .fill("gsk_test_key_0000WXYZ");
  await groq.getByRole("button", { name: "Prüfen und speichern" }).click();

  await expect(
    groq.getByText("Geprüft und gespeichert: 12 Modelle erreichbar."),
  ).toBeVisible();
  await expect(groq.getByText("Verbunden · 12 Modelle")).toBeVisible();
  await expect(groq.getByText("…WXYZ")).toBeVisible();
  await expect(
    groq.getByLabel("Schlüssel für Groq", { exact: true }),
  ).toHaveValue("");
  expect(sent).toEqual([{ service: "groq", key: "gsk_test_key_0000WXYZ" }]);
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("a refused key shows the service's answer and keeps nothing", async ({
  page,
}) => {
  await page.route("**/api/owner/model-keys", (route) =>
    route.fulfill({
      status: 422,
      json: {
        error: "key_rejected",
        message:
          "Der Dienst hat den Schlüssel abgelehnt. Prüfe ihn und versuche es erneut.",
      },
    }),
  );
  await page.goto("/ui-fixtures/model-keys");
  const groq = page.locator(".own-key", { hasText: "Groq" });

  await groq
    .getByLabel("Schlüssel für Groq", { exact: true })
    .fill("gsk_wrong_key_00000000");
  await groq.getByRole("button", { name: "Prüfen und speichern" }).click();

  await expect(groq.getByRole("alert")).toHaveText(
    "Der Dienst hat den Schlüssel abgelehnt. Prüfe ihn und versuche es erneut.",
  );
  await expect(groq.getByText("Kein Schlüssel")).toBeVisible();
});
