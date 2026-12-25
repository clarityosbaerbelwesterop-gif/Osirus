import { expect, test } from "@playwright/test";

// The blog under Hilfe: a visitor finds it from the help page, opens an
// article, follows a link inside it and reads on, on a phone without
// sideways scrolling.

test("a visitor goes from help to the blog, reads an article and follows it to the next", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/hilfe");
  await page.getByRole("link", { name: "Alle Beiträge im Blog" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Blog" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBe(0);

  await page
    .getByRole("link", {
      name: "Agents, Code und Bots: was Osirus für dich erledigt",
    })
    .click();
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Agents, Code und Bots: was Osirus für dich erledigt",
    }),
  ).toBeVisible();
  await expect(page.getByText("Min. Lesezeit").first()).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBe(0);

  await page.getByRole("link", { name: "So funktionieren Freigaben" }).click();
  await expect(
    page.getByRole("heading", {
      level: 1,
      name: "Freigaben: nichts geht ohne dich nach außen",
    }),
  ).toBeVisible();

  const readOn = page.getByRole("region", { name: "Weiterlesen" });
  await expect(readOn.getByRole("link")).toHaveCount(2);
  await page
    .getByRole("navigation", { name: "Rechtliches" })
    .getByRole("link")
    .click();
  await expect(page).toHaveURL(/\/$/);
});

test("an address without an article shows the not-found page", async ({
  page,
}) => {
  const response = await page.goto("/hilfe/blog/gibt-es-nicht");

  expect(response?.status()).toBe(404);
  await expect(page.getByText("Diese Seite gibt es nicht")).toBeVisible();
});
