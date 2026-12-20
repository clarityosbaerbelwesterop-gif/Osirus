import { expect, test } from "@playwright/test";
import { mockApis, openSurface } from "./support";

test.use({ reducedMotion: "reduce" });

test("the web toggle visibly changes state and keeps the chosen prompt editable", async ({
  page,
}) => {
  const log = await mockApis(page);
  await openSurface(page, "agents-chat-empty");
  const web = page.getByRole("button", { name: "Web", exact: true });
  const fill = () => web.evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.mouse.move(0, 0);
  const before = await fill();
  await web.click();
  await page.mouse.move(0, 0);
  await expect(web).toHaveAttribute("aria-pressed", "true");
  await expect.poll(fill, { timeout: 1500 }).not.toEqual(before);
  await page
    .getByRole("button", { name: "E-Mail schreiben" })
    .click({ timeout: 2500 });
  const field = page.getByRole("textbox", { name: "Nachricht" });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(/E-Mail an einen Kunden/);
  expect(log.filter((e) => e.path === "/api/chat/stream")).toHaveLength(0);
});
test("mobile chat fits the quick actions and exposes usable touch targets", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockApis(page);
  await openSurface(page, "agents-chat-empty");
  await expect(page.getByRole("button", { name: "Code prüfen" })).toBeVisible();
  for (const el of await page
    .locator(".ac-hero button, .ac-hero a, .ac .topbar :is(button,a)")
    .all()) {
    if (!(await el.isVisible())) continue;
    const box = await el.boundingBox();
    expect(
      await el.evaluate((element) => (element as HTMLElement).offsetHeight),
      (await el.getAttribute("aria-label")) ?? (await el.innerText()),
    ).toBeGreaterThanOrEqual(44);
    expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  }
});

test("mobile settings keep all desktop sections in one selector", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApis(page);
  await openSurface(page, "settings");
  const nav = page.getByRole("navigation", {
    name: "Bereiche der Einstellungen",
  });
  const links = nav.getByRole("link");
  const sections = await links.evaluateAll((items) =>
    items.map((item) => ({
      label: item.textContent?.trim(),
      href: item.getAttribute("href"),
    })),
  );
  expect(sections.length).toBeGreaterThan(0);
  const picker = nav.getByRole("combobox", { name: "Einstellungsbereich" });
  await expect(picker).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(picker).toBeVisible();
  await expect(links).toHaveCount(0);
  expect(
    await picker.locator("option:enabled").evaluateAll((items) =>
      items.map((item) => ({
        label: item.textContent?.trim(),
        href: item.getAttribute("value"),
      })),
    ),
  ).toEqual(sections);
});
