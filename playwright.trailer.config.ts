import { defineConfig } from "@playwright/test";

// The product trailer (owner's request 2026-11-30: a short video of Osirus
// in use, at the bottom of the landing page). Records one real session on
// the live site with a fresh test account, which is deleted at the end.
// Manual only (.github/workflows/product-trailer.yml).
export default defineConfig({
  testDir: "./e2e-trailer",
  outputDir: "test-results-trailer",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  // A real Code run with its approvals takes minutes.
  timeout: 20 * 60_000,
  reporter: [["list"]],
  use: {
    baseURL: process.env.PROD_BASE_URL ?? "https://osirus-ai.com",
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
    colorScheme: "dark",
    locale: "de-DE",
    timezoneId: "Europe/Berlin",
    screenshot: "off",
    trace: "off",
    video: "off",
    // No click or wait may hang the recording until the job's timeout.
    actionTimeout: 15_000,
  },
});
