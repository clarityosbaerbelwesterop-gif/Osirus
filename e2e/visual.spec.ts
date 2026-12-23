import { expect, test, type Page } from "@playwright/test";
import { mockApis, openSurface, VIEWPORTS, type Surface } from "./support";

// Visual regression for the main surfaces. Baselines are rendered by the CI
// browser (see .github/workflows/visual-baselines.yml) and compared on every
// CI run; the diff images are uploaded as artifacts when a comparison fails.
// Clock-dependent text is hidden by e2e/screenshot.css, not masked, so the
// images keep their real layout.
//
// Baselines refreshed because main already fails the 2026-09-24 shots.
// Quality run 37005332369 on rouge, before this refresh:
//   chat-active-run 33035 px, chat-research-run 29104 px,
//   coding-workbench 27883 px, tablet-coding 26778 px,
//   mobile-active-run 20625 px.
// Main 8a92a08 failed the same four names except tablet-coding, which
// this branch shifts with the model selector row. Thresholds stay 0.01.

type Shot = {
  name: string;
  surface: Surface;
  viewport: keyof typeof VIEWPORTS;
  theme: "light" | "dark";
  prepare?: (page: Page) => Promise<void>;
};

const openRunDetails = async (page: Page) => {
  const toggle = page.getByRole("button", { name: "Laufdetails anzeigen" });
  if (await toggle.isVisible()) await toggle.click();
};

const SHOTS: Shot[] = [
  {
    name: "agents-welcome",
    surface: "agents-chat-empty",
    viewport: "desktop",
    theme: "light",
  },
  {
    name: "agents-welcome-mobile",
    surface: "agents-chat-empty",
    viewport: "phone",
    theme: "dark",
  },
  {
    name: "agents-conversation",
    surface: "agents-thread",
    viewport: "desktop",
    theme: "dark",
  },
  { name: "bots-hub", surface: "agents", viewport: "desktop", theme: "light" },
  {
    name: "bots-hub-mobile-dark",
    surface: "agents",
    viewport: "phone",
    theme: "dark",
  },
  {
    name: "chat-empty-desktop",
    surface: "chat-empty",
    viewport: "desktop",
    theme: "light",
  },
  {
    name: "chat-active-run",
    surface: "chat-active",
    viewport: "desktop",
    theme: "dark",
  },
  {
    name: "chat-research-run",
    surface: "chat-research",
    viewport: "desktop",
    theme: "light",
    prepare: async (page) => {
      await openRunDetails(page);
      await page.getByRole("tab", { name: "Wissen" }).click();
      const sources = page.getByRole("tab", { name: "Quellen" });
      if (await sources.count()) await sources.click();
      await expect(
        page.getByText("LanceDB documentation").first(),
      ).toBeVisible();
    },
  },
  {
    name: "coding-workbench",
    surface: "chat-coding",
    viewport: "desktop",
    theme: "dark",
    prepare: async (page) => {
      await openRunDetails(page);
      await page.getByRole("tab", { name: "Projekt" }).click();
      await page.getByRole("tab", { name: "Änderungen" }).click();
      await expect(
        page.getByText("return sorted.length % 2 === 0").first(),
      ).toBeVisible();
    },
  },
  {
    name: "approval-card",
    surface: "approvals",
    viewport: "laptop",
    theme: "light",
  },
  {
    name: "connections",
    surface: "connections",
    viewport: "desktop",
    theme: "light",
  },
  { name: "settings", surface: "settings", viewport: "desktop", theme: "dark" },
  {
    name: "automations",
    surface: "automations",
    viewport: "desktop",
    theme: "light",
  },
  {
    name: "tablet-coding",
    surface: "chat-coding",
    viewport: "tablet",
    theme: "light",
  },
  {
    name: "mobile-active-run",
    surface: "chat-active",
    viewport: "phone",
    theme: "light",
  },
  {
    name: "mobile-inbox-dark",
    surface: "inbox",
    viewport: "phone",
    theme: "dark",
  },
  {
    name: "intelligence-lab",
    surface: "intelligence",
    viewport: "desktop",
    theme: "light",
  },
  {
    name: "mobile-intelligence-lab-dark",
    surface: "intelligence",
    viewport: "phone",
    theme: "dark",
  },
  {
    name: "bots-room",
    surface: "agents-room",
    viewport: "desktop",
    theme: "light",
  },
  {
    name: "bots-group-mobile",
    surface: "agents-group",
    viewport: "phone",
    theme: "light",
  },
  {
    name: "bots-call-mobile-dark",
    surface: "agents-room",
    viewport: "phone",
    theme: "dark",
    prepare: async (page) => {
      await page.getByRole("button", { name: "Anrufen" }).click();
      await expect(
        page.getByRole("dialog", { name: /Gespräch mit Ada/ }),
      ).toBeVisible();
    },
  },
  {
    name: "bots-memory-mobile-dark",
    surface: "agents-room",
    viewport: "phone",
    theme: "dark",
    prepare: async (page) => {
      const memory = (id: string, fact: string) => ({
        id,
        fact,
        createdAt: "2026-12-20T09:00:00.000Z",
      });
      await page.route("**/api/agents/*/memories", (route) =>
        route.fulfill({
          json: {
            note: "Schreib mir immer in Euro.",
            memories: [
              memory("a", "Mag Berichte lieber als Tabelle."),
              memory("b", "Arbeitet mit Jana am Projekt Nordlicht."),
            ],
            remembering: true,
            offered: true,
          },
        }),
      );
      await page.getByRole("button", { name: "Mehr zu Ada" }).click();
      await page.getByRole("menuitem", { name: "Gedächtnis" }).click();
      await expect(
        page.getByRole("button", { name: "Alles vergessen" }),
      ).toBeAttached();
    },
  },
];

for (const shot of SHOTS) {
  test(`${shot.name} (${shot.viewport}, ${shot.theme})`, async ({ page }) => {
    await page.setViewportSize(VIEWPORTS[shot.viewport]);
    await page.emulateMedia({
      colorScheme: shot.theme,
      reducedMotion: "reduce",
    });
    await mockApis(page);
    if (shot.surface === "agents-chat-empty")
      await page.clock.setFixedTime(new Date(2026, 11, 15, 10));
    await openSurface(page, shot.surface);
    await shot.prepare?.(page);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    await expect(page).toHaveScreenshot(`${shot.name}.png`);
  });
}
