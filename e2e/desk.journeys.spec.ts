import { test, expect } from "@playwright/test";
import { mockApis, openSurface } from "./support";
test.use({ viewport: { width: 390, height: 844 } });
test("a call continues after speech and never listens after hanging up", async ({
  page,
}) => {
  await mockApis(page);
  await page.addInitScript(() => {
    const counter = { count: 0 };
    Object.assign(window, {
      counter,
      SpeechRecognition: class {
        onresult?: (e: unknown) => void;
        start() {
          if (++counter.count === 1)
            this.onresult?.({
              results: [
                Object.assign([{ transcript: "Hallo" }], { isFinal: true }),
              ],
            });
        }
        stop() {}
      },
    });
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        getVoices: () => [],
        cancel() {},
        speak(a: SpeechSynthesisUtterance) {
          a.onstart?.(new Event("start") as SpeechSynthesisEvent);
          setTimeout(
            () => a.onend?.(new Event("end") as SpeechSynthesisEvent),
            100,
          );
        },
      },
    });
  });
  await page.goto("/ui-fixtures/agents-room?voice=1");
  await page.getByLabel("Automatisch weiter zuhören").check();
  await page.getByRole("button", { name: "Sprechen", exact: true }).click();
  await expect.poll(() => page.evaluate("window.counter.count")).toBe(2);
  await page.getByText("Auflegen").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate("window.counter.count")).toBe(2);
});
test("private notes and background tasks are saved from the room", async ({
  page,
}) => {
  await mockApis(page);
  const posts: unknown[] = [];
  await page.route("**/api/agents/*/projects", (route) => {
    if (route.request().method() === "POST")
      posts.push(route.request().postDataJSON());
    return route.fulfill({
      json: { bots: [], documents: [], note: "", checkpoint: null },
    });
  });
  await openSurface(page, "agents-room");
  await page.getByRole("button", { name: "Computer" }).click();
  await page.getByRole("tab", { name: "Projekte" }).click();
  await page.getByLabel("Notiz für Ada").fill("Immer in Euro");
  await page.getByText("Notiz speichern").click();
  await page.getByLabel("Auftrag", { exact: true }).fill("Monatsbericht");
  await page.getByText("Im Hintergrund starten").click();
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[0]).toMatchObject({ action: "note", note: "Immer in Euro" });
  expect(posts[1]).toMatchObject({ action: "task", goal: "Monatsbericht" });
});
test("camera preview stays local until a frame is sent and stops on hang-up", async ({
  page,
}) => {
  const log = await mockApis(page);
  await page.addInitScript(() => {
    Object.assign(window, { SpeechRecognition: class {} });
    const capture = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 160;
      canvas.height = 120;
      const feed = canvas.captureStream(10);
      Object.assign(window, { feed });
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "green";
      ctx.fillRect(0, 0, 160, 120);
      return feed;
    };
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: capture, getDisplayMedia: capture },
    });
  });
  let uploads = 0;
  await page.route("**/api/attachments", (route) => {
    uploads++;
    return route.fulfill({
      json: {
        attachment: {
          id: "22222222-2222-4222-8222-222222222222",
          status: "parsed",
        },
      },
    });
  });
  await page.goto("/ui-fixtures/agents-room?voice=1");
  await page.getByRole("button", { name: "Kamera" }).click();
  await expect
    .poll(() =>
      page.locator("video").evaluate((e) => (e as HTMLVideoElement).videoWidth),
    )
    .toBe(160);
  expect(uploads).toBe(0);
  await page.getByRole("button", { name: "Bild senden" }).click();
  await expect
    .poll(() => log.filter((e) => e.path === "/api/chat/stream").length)
    .toBe(1);
  expect(uploads).toBe(1);
  await page.getByText("Auflegen").click();
  await expect
    .poll(() => page.evaluate("window.feed.getTracks()[0].readyState"))
    .toBe("ended");
});
test("browser takeover requires confirmation and scales clicks to the remote screen", async ({
  page,
}) => {
  await mockApis(page);
  const calls: Record<string, unknown>[] = [];
  let manual = false;
  await page.route("**/api/agents/*/desktop", async (route) => {
    const action = route.request().postDataJSON();
    calls.push(action);
    if (action.action === "takeover") manual = true;
    await route.fulfill({
      json: {
        url: "https://example.org",
        manual,
        image:
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XHJoAAAAAElFTkSuQmCC",
      },
    });
  });
  await openSurface(page, "agents-room");
  await page.getByRole("button", { name: "Computer" }).click();
  await page.getByRole("tab", { name: "Browser" }).click();
  const target = page.getByRole("button", { name: "In die Webseite klicken" });
  await expect(target).toBeDisabled();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByText("Steuerung übernehmen").click();
  await expect(target).toBeEnabled();
  await target.click();
  await expect.poll(() => calls.some((c) => c.action === "click")).toBe(true);
  const point = calls.find((c) => c.action === "click")!;
  expect(Math.abs(Number(point.x) - 512)).toBeLessThan(5);
  expect(Math.abs(Number(point.y) - 320)).toBeLessThan(5);
});
