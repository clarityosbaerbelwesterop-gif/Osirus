import { expect, test } from "@playwright/test";
import { mockApis, openSurface } from "./support";

test.use({ viewport: { width: 390, height: 844 } });

test("calling a bot waits for a gesture and reads one answer aloud", async ({
  page,
}) => {
  const log = await mockApis(page);
  await page.addInitScript(() => {
    const turns = { starts: 0, spoken: "" };
    Object.assign(window, {
      turns,
      SpeechRecognition: class {
        onresult?: (event: unknown) => void;
        start() {
          turns.starts++;
          const result = Object.assign([{ transcript: "Hallo Ada" }], {
            isFinal: true,
          });
          const deliver = () =>
            this.onresult?.({ resultIndex: 0, results: [result] });
          deliver();
          deliver();
        }
        stop() {}
      },
    });
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        speak(utterance: SpeechSynthesisUtterance) {
          turns.spoken = utterance.text;
        },
        cancel() {},
      },
    });
    if (typeof SpeechSynthesisUtterance === "undefined")
      Object.assign(window, {
        SpeechSynthesisUtterance: class {
          constructor(public text: string) {}
        },
      });
  });
  await page.goto("/ui-fixtures/agents-room?voice=1");
  const dialog = page.getByRole("dialog", { name: /Ada/ });
  await expect(dialog).toBeVisible();
  expect(await page.evaluate("window.turns.starts")).toBe(0);
  await dialog.getByRole("button", { name: "Sprechen" }).click();
  await expect
    .poll(() => page.evaluate("window.turns.spoken"))
    .toBe("Hallo! Wie kann ich helfen?");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\?session=/);
  expect(log.filter((entry) => entry.path === "/api/chat/stream")).toHaveLength(
    1,
  );
});

test("voice explains missing support and returns focus", async ({ page }) => {
  await mockApis(page);
  await page.addInitScript(() =>
    Object.assign(window, {
      SpeechRecognition: undefined,
      webkitSpeechRecognition: undefined,
    }),
  );
  await openSurface(page, "agents-room");
  const call = page.getByRole("button", { name: "Anrufen" });
  await call.click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByText(/unterstützt keine Spracherkennung/),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Auflegen" }).click();
  await expect(call).toBeFocused();
});

test("the computer can retry an offline listing and download a file", async ({
  page,
}) => {
  await mockApis(page);
  let attempts = 0;
  await page.route("**/api/agents/*/computer", (route) =>
    ++attempts === 1
      ? route.abort()
      : route.fulfill({
          json: {
            ok: true,
            result: { entries: [{ name: "A & B.pdf", type: "file" }] },
          },
        }),
  );
  await openSurface(page, "agents-room");
  await page.getByRole("button", { name: "Mehr zu Ada" }).click();
  await page.getByRole("menuitem", { name: "Computer" }).click();
  const drawer = page.getByRole("dialog");
  await drawer.getByRole("tab", { name: "Dateien" }).click();
  await expect(drawer.getByRole("alert")).toContainText("Computer");
  await drawer.getByRole("button", { name: "Erneut versuchen" }).click();
  await expect(drawer.getByRole("link", { name: /A & B.pdf/ })).toHaveAttribute(
    "href",
    /computer\/file\?path=A%20%26%20B.pdf$/,
  );
  expect(attempts).toBe(2);
});

test("the drawer shows only recorded commands and changed files", async ({
  page,
}) => {
  await mockApis(page);
  const frames = [
    { type: "computer", phase: "open" },
    { type: "computer", phase: "running", command: "printf 123 > data.txt" },
    {
      type: "computer",
      step: {
        command: "printf 123 > data.txt",
        output: "Meldung",
        exitCode: 0,
        durationMs: 20,
        reason: "Speichert die Zahl.",
      },
    },
    { type: "artifacts", files: [{ path: "data.txt", size: 3 }] },
    {
      type: "computer",
      step: {
        command: "sleep 20",
        output: "timed out after 10s",
        exitCode: null,
        durationMs: 10000,
        reason: "Wartet.",
      },
    },
    { type: "computer", phase: "failed" },
    { type: "text", text: "Die Datei ist fertig." },
    { type: "done", messageId: "test", latencyMs: 1 },
  ];
  await page.route("**/api/chat/stream", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: frames
        .map((frame) => "data: " + JSON.stringify(frame) + "\n\n")
        .join(""),
    }),
  );
  await openSurface(page, "agents-room");
  const message = page.getByRole("textbox", { name: "Nachricht" });
  await message.fill("Speichere die Zahl.");
  await message.press("Enter");
  await expect(page.getByText("Die Datei ist fertig.")).toBeVisible();
  await page.getByRole("button", { name: "Mehr zu Ada" }).click();
  await page.getByRole("menuitem", { name: "Computer" }).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByText(/printf 123/)).toHaveCount(1);
  await expect(
    drawer.getByText("Zeitlimit erreicht", { exact: true }).first(),
  ).toBeVisible();
  await expect(drawer.getByText("Fehler", { exact: true })).toHaveCount(0);
  await drawer.getByText(/printf 123/).click();
  await expect(drawer.getByText("Meldung")).toBeVisible();
  await expect(drawer.getByRole("link", { name: /data.txt/ })).toBeVisible();
});

test("a failed group message stays editable and does not appear as sent", async ({
  page,
}) => {
  await mockApis(page);
  await page.route("**/api/group-chats/*/messages", (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await openSurface(page, "agents-group");
  const message = page.getByRole("textbox", { name: "Nachricht" });
  await message.fill("Bitte prüfe morgen meine Datei");
  await message.press("Enter");
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Die Nachricht wurde nicht gesendet." }),
  ).toBeVisible();
  await expect(message).toHaveValue("Bitte prüfe morgen meine Datei");
  await expect(
    page.locator(".ac-user").filter({ hasText: "Bitte prüfe morgen" }),
  ).toHaveCount(0);
});
