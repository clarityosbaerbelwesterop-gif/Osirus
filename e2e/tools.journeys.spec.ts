import { expect, test, type Page, type Route } from "@playwright/test";
import { mockApis, openSurface } from "./support";

// A bot's tool work in the chat (package 1): reads it ran on its own fold
// into one line, and the actions of a message wait on one card. The person
// picks the actions, can correct their input, and the bot answers after.

const SESSION = "66666666-6666-4666-8666-666666666666";
const CARD_MESSAGE = "6f1e2d3c-4b5a-4968-8778-695a4b3c2d1e";
const BUNDLE = "0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d";
const SEND = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const ARCHIVE = "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a";
const QUESTION =
  "Schau in mein Postfach und antworte Anna, dass Dienstag passt. Leg ihre Mail danach ab.";

type Frame = Record<string, unknown>;

const sse = (frames: Frame[]) =>
  frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("");

/** Answers the chat stream with `frames` and records what was sent. */
async function streamWith(page: Page, frames: Frame[][]) {
  const sent: Array<Record<string, unknown>> = [];
  await page.route("**/api/chat/stream", (route: Route) => {
    sent.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: sse(frames[Math.min(sent.length - 1, frames.length - 1)]!),
    });
  });
  return sent;
}

/** Answers card decisions with `settle(body)` and records what was sent. */
async function decisionsWith(
  page: Page,
  settle: (body: { decisions: Array<Record<string, unknown>> }) => unknown,
) {
  const sent: Array<Record<string, unknown>> = [];
  await page.route("**/api/chat/tool", (route: Route) => {
    const body = route.request().postDataJSON() as {
      decisions: Array<Record<string, unknown>>;
    };
    sent.push(body);
    return route.fulfill({ status: 200, json: { bundle: settle(body) } });
  });
  return sent;
}

const answer = (text: string): Frame[] => [
  {
    type: "start",
    sessionId: SESSION,
    title: "Anna antworten",
    created: false,
    cached: false,
  },
  { type: "text", text },
  { type: "done", messageId: null, latencyMs: 400 },
];

test("a bot's card runs only the picked action with the corrected text, then the bot answers", async ({
  page,
}) => {
  // Arrange
  await mockApis(page);
  const streams = await streamWith(page, [
    answer("Erledigt: Ich habe Anna für Mittwoch zugesagt."),
  ]);
  const decisions = await decisionsWith(page, (body) => ({
    id: BUNDLE,
    status: "settled",
    steps: [],
    actions: [
      {
        id: SEND,
        label: "mail: Antwort senden",
        arguments: body.decisions[0]!.arguments,
        reason: "Anna zusagen, dass Dienstag passt.",
        status: "done",
        error: null,
      },
      {
        id: ARCHIVE,
        label: "mail: Nachricht ablegen",
        arguments: { messageId: "msg-4711", folder: "Erledigt" },
        reason: "Annas Mail danach ablegen.",
        status: "denied",
        error: null,
      },
    ],
  }));
  await openSurface(page, "agents-tool-card");
  const card = page.getByRole("region", { name: "Freigabe" });
  await expect(card).toContainText("2 Aktionen warten auf deine Freigabe");
  await expect(card).toContainText("2 Sachen nachgesehen");
  await expect(card).toContainText("kalender: Termine lesen");

  // Act
  await card.getByLabel("mail: Nachricht ablegen").uncheck();
  await card
    .getByLabel("Text")
    .fill("Hallo Anna,\n\nMittwoch passt mir besser.\n\nBärbel");
  await card.getByRole("button", { name: "1 von 2 ausführen" }).click();

  // Assert
  await expect(page.getByText("Erledigt: Ich habe Anna")).toBeVisible();
  expect(decisions).toEqual([
    {
      sessionId: SESSION,
      messageId: CARD_MESSAGE,
      bundleId: BUNDLE,
      decisions: [
        {
          id: SEND,
          approve: true,
          arguments: {
            to: "anna@example.com",
            subject: "Re: Termin nächste Woche",
            text: "Hallo Anna,\n\nMittwoch passt mir besser.\n\nBärbel",
          },
        },
        { id: ARCHIVE, approve: false },
      ],
    },
  ]);
  expect(streams).toHaveLength(1);
  expect(streams[0]).toMatchObject({
    sessionId: SESSION,
    message: QUESTION,
    regenerate: true,
    toolMessageId: CARD_MESSAGE,
  });
  await expect(card).toContainText("1 von 2 ausgeführt");
  await expect(card).toContainText("Ausgeführt");
  await expect(card).toContainText("Nicht ausgeführt");
  await expect(card.getByRole("button")).toHaveCount(0);
});

const waitingCard = {
  id: BUNDLE,
  status: "pending",
  steps: [],
  actions: [
    {
      id: SEND,
      label: "mail: Antwort senden",
      arguments: { to: "anna@example.com", text: "Dienstag passt." },
      reason: "Anna zusagen, dass Dienstag passt.",
      status: "pending",
      error: null,
    },
  ],
};

test("an approval can be taken back before anything runs, and the chat is free again", async ({
  page,
}) => {
  // Arrange: the server holds the approval until the test ends.
  await mockApis(page);
  const streams = await streamWith(page, [answer("Alles klar.")]);
  const undone: unknown[] = [];
  let release = () => {};
  const holding = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/chat/tool", async (route: Route) => {
    const body = route.request().postDataJSON() as { undo?: true };
    if (body.undo) undone.push(body);
    else await holding;
    return route.fulfill({ status: 200, json: { bundle: waitingCard } });
  });
  await openSurface(page, "agents-tool-card");
  const card = page.getByRole("region", { name: "Freigabe" });

  await card.getByLabel("Text").fill("Mittwoch passt mir besser.");

  // Act
  await card.getByRole("button", { name: "2 von 2 ausführen" }).click();
  await expect(card).toContainText("Geht gleich raus");
  await expect(card).toContainText(/Noch (10|9|8) s/);
  await card.getByRole("button", { name: "Rückgängig" }).click();

  // Assert
  await expect(card).toContainText("Eine Aktion wartet auf deine Freigabe");
  await expect(card.getByRole("button", { name: "Ausführen" })).toBeEnabled();
  // The person's correction is still there.
  await expect(card.getByLabel("Text")).toHaveValue(
    "Mittwoch passt mir besser.",
  );
  expect(undone).toEqual([
    {
      sessionId: SESSION,
      messageId: CARD_MESSAGE,
      bundleId: BUNDLE,
      undo: true,
    },
  ]);
  expect(streams).toHaveLength(0);

  // The late answer of the request that held it changes nothing.
  const message = page.getByRole("textbox", { name: "Nachricht" });
  await message.fill("Warte noch damit.");
  await message.press("Enter");
  await expect(page.getByText("Alles klar.")).toBeVisible();
  release();
  await expect(card.getByRole("button", { name: "Ausführen" })).toBeEnabled();
  expect(streams).toHaveLength(1);
  expect(streams[0]).toMatchObject({ message: "Warte noch damit." });
});

test("the stop button takes a held approval back as well", async ({ page }) => {
  // Arrange
  await mockApis(page);
  const streams = await streamWith(page, [answer("Alles klar.")]);
  await page.route("**/api/chat/tool", (route: Route) =>
    (route.request().postDataJSON() as { undo?: true }).undo
      ? route.fulfill({ status: 200, json: { bundle: waitingCard } })
      : new Promise<void>(() => {}),
  );
  await openSurface(page, "agents-tool-card");
  const card = page.getByRole("region", { name: "Freigabe" });
  await card.getByRole("button", { name: "2 von 2 ausführen" }).click();

  // Act
  await page.getByRole("button", { name: "Freigabe zurücknehmen" }).click();

  // Assert
  await expect(card).toContainText("Eine Aktion wartet auf deine Freigabe");
  expect(streams).toHaveLength(0);
});

test("after ten seconds an approval runs and cannot be taken back", async ({
  page,
}) => {
  // Arrange
  await page.clock.install();
  await mockApis(page);
  await page.route("**/api/chat/tool", () => new Promise(() => {}));
  await openSurface(page, "agents-tool-card");
  const card = page.getByRole("region", { name: "Freigabe" });
  await card.getByRole("button", { name: "2 von 2 ausführen" }).click();
  await expect(card.getByRole("button", { name: "Rückgängig" })).toBeVisible();

  // Act
  await page.clock.runFor(10_500);

  // Assert
  await expect(card).toContainText("Wird ausgeführt …");
  await expect(card.getByRole("button")).toHaveCount(0);
});

test("discarding a card approves nothing and the bot answers without it", async ({
  page,
}) => {
  // Arrange
  await mockApis(page);
  await streamWith(page, [answer("Gut, ich schicke nichts.")]);
  const decisions = await decisionsWith(page, (body) => ({
    id: BUNDLE,
    status: "settled",
    steps: [],
    actions: body.decisions.map((decision, index) => ({
      id: decision.id,
      label: index ? "mail: Nachricht ablegen" : "mail: Antwort senden",
      arguments: {},
      reason: "",
      status: "denied",
      error: null,
    })),
  }));
  await openSurface(page, "agents-tool-card");
  const card = page.getByRole("region", { name: "Freigabe" });

  // Act
  await card.getByRole("button", { name: "Verwerfen" }).click();

  // Assert
  await expect(page.getByText("Gut, ich schicke nichts.")).toBeVisible();
  expect(decisions[0]!.decisions).toEqual([
    { id: SEND, approve: false },
    { id: ARCHIVE, approve: false },
  ]);
  await expect(card).toContainText("Verworfen");
});

test("a bot reads on its own, then shows a new card live and answers once it is approved", async ({
  page,
}) => {
  // Arrange
  await mockApis(page);
  const LIVE_SESSION = "77777777-7777-4777-8777-777777777777";
  const LIVE_CARD = "8a9b0c1d-2e3f-4a5b-8c6d-7e8f9a0b1c2d";
  const LIVE_BUNDLE = "9b0c1d2e-3f4a-4b5c-8d6e-8f9a0b1c2d3e";
  const LIVE_ACTION = "a0b1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c4d";
  const step = {
    id: "s1",
    label: "github: Datei lesen",
    reason: "Die README lesen.",
    error: null,
  };
  const streams = await streamWith(page, [
    [
      {
        type: "start",
        sessionId: LIVE_SESSION,
        title: "README verbessern",
        created: true,
        cached: false,
      },
      { type: "tool_step", step: { ...step, status: "running" } },
      { type: "tool_step", step: { ...step, status: "done" } },
      {
        type: "tool_bundle",
        messageId: LIVE_CARD,
        bundle: {
          id: LIVE_BUNDLE,
          status: "pending",
          steps: [{ ...step, status: "done" }],
          actions: [
            {
              id: LIVE_ACTION,
              label: "github: Datei schreiben",
              arguments: { path: "README.md", content: "# Stats-Lib" },
              reason: "Die verbesserte README speichern.",
              status: "pending",
              error: null,
            },
          ],
        },
      },
      { type: "done", messageId: LIVE_CARD, latencyMs: 0 },
    ],
    [
      {
        type: "start",
        sessionId: LIVE_SESSION,
        title: "README verbessern",
        created: false,
        cached: false,
      },
      { type: "text", text: "Die README ist gespeichert." },
      { type: "done", messageId: null, latencyMs: 300 },
    ],
  ]);
  const decisions = await decisionsWith(page, () => ({
    id: LIVE_BUNDLE,
    status: "settled",
    steps: [{ ...step, status: "done" }],
    actions: [
      {
        id: LIVE_ACTION,
        label: "github: Datei schreiben",
        arguments: { path: "README.md", content: "# Stats-Lib" },
        reason: "Die verbesserte README speichern.",
        status: "done",
        error: null,
      },
    ],
  }));
  await openSurface(page, "agents-room");
  const message = page.getByRole("textbox", { name: "Nachricht" });

  // Act
  await message.fill("Verbessere die README und speichere sie.");
  await message.press("Enter");
  const card = page.getByRole("region", { name: "Freigabe" });
  await expect(card).toContainText("Eine Aktion wartet auf deine Freigabe");
  await expect(card).toContainText("Eine Sache nachgesehen");
  await card.getByRole("button", { name: "Ausführen" }).click();

  // Assert
  await expect(page.getByText("Die README ist gespeichert.")).toBeVisible();
  expect(decisions[0]).toMatchObject({
    sessionId: LIVE_SESSION,
    messageId: LIVE_CARD,
    bundleId: LIVE_BUNDLE,
    decisions: [{ id: LIVE_ACTION, approve: true }],
  });
  expect(streams[1]).toMatchObject({
    toolMessageId: LIVE_CARD,
    regenerate: true,
    message: "Verbessere die README und speichere sie.",
  });
  await expect(card).toContainText("Ausgeführt");
});

test("reads a bot ran for an answer fold into one line that opens", async ({
  page,
}) => {
  // Arrange
  await mockApis(page);
  const step = {
    id: "s1",
    label: "github: Datei lesen",
    reason: "Die README lesen.",
    error: null,
  };
  await streamWith(page, [
    [
      {
        type: "start",
        sessionId: "88888888-8888-4888-8888-888888888888",
        title: "README",
        created: true,
        cached: false,
      },
      { type: "tool_step", step: { ...step, status: "running" } },
      { type: "tool_step", step: { ...step, status: "done" } },
      { type: "text", text: "Die README beschreibt drei Funktionen." },
      { type: "done", messageId: null, latencyMs: 300 },
    ],
  ]);
  await openSurface(page, "agents-room");
  const message = page.getByRole("textbox", { name: "Nachricht" });

  // Act
  await message.fill("Was steht in der README?");
  await message.press("Enter");
  await expect(
    page.getByText("Die README beschreibt drei Funktionen."),
  ).toBeVisible();
  const toggle = page.getByRole("button", { name: "Eine Sache nachgesehen" });
  await toggle.click();

  // Assert
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("github: Datei lesen")).toBeVisible();
});
