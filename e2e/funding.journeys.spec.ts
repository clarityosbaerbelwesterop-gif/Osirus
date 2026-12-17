import { expect, test } from "@playwright/test";
test("owner budgets fit a phone and record the actual debit without a checkout", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const receipts: unknown[] = [];
  await page.route("**/api/billing/provider-receipts", async (route) => {
    receipts.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: { recorded: true } });
  });
  await page.goto("/ui-fixtures/provider-budgets");
  const panel = page.locator(".table-wrap");
  await expect(panel).toBeVisible({ timeout: 3000 });
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.getByText("Beleg für UnoRouter erfassen").click();
  await page.getByRole("textbox", { name: "Belegnummer" }).fill("A-1/02");
  await page.getByRole("textbox", { name: /Abbuchung/ }).fill("5,83");
  await page.getByRole("button", { name: "Beleg speichern" }).click();
  await expect(page.getByText("Beleg erfasst.")).toBeVisible();
  expect(receipts).toEqual([
    { provider: "unorouter", receipt: "A-1/02", amountCents: 583 },
  ]);
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});
