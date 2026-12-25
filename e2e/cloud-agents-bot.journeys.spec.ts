import { expect, test, type Page, type Route } from "@playwright/test";
import {
  CLOUD_AGENT_CARD,
  CLOUD_AGENT_IDS,
} from "../src/app/ui-fixtures/cloud-agents-fixtures";
import { mockApis, openSurface } from "./support";

// A bot hands work to a cloud agent: the person reads on the card what will
// start and approves that, and the bot's message at the end leads to it.

const { session, message, bundle, action, input } = CLOUD_AGENT_CARD;
const STARTED = `/app/cloud/${CLOUD_AGENT_IDS.starting}`;

/** The card's answer and the bot's next message; what was sent for both. */
async function serve(page: Page) {
  const sent = {
    decisions: [] as Array<Record<string, unknown>>,
    questions: [] as Array<Record<string, unknown>>,
  };
  await mockApis(page);
  await page.route("**/api/chat/tool", (route: Route) => {
    const body = route.request().postDataJSON() as {
      decisions: Array<{ approve: boolean; arguments?: unknown }>;
    };
    sent.decisions.push(body);
    const [decision] = body.decisions;
    return route.fulfill({
      json: {
        bundle: {
          id: bundle,
          status: "settled",
          steps: [],
          actions: [
            {
              id: action,
              label: "Cloud Agent starten",
              arguments: decision!.arguments ?? input,
              reason: "Der Fehler liegt im Code des Shops.",
              status: decision!.approve ? "done" : "denied",
              error: null,
            },
          ],
        },
      },
    });
  });
  await page.route("**/api/chat/stream", (route: Route) => {
    sent.questions.push(route.request().postDataJSON());
    const frames = [
      {
        type: "start",
        sessionId: session,
        title: "Shop und Werkzeuge",
        created: false,
        cached: false,
      },
      {
        type: "text",
        text: `Der Cloud Agent [Login im Shop](${STARTED}) arbeitet jetzt daran.`,
      },
      { type: "done", messageId: null, latencyMs: 300 },
    ];
    return route.fulfill({
      contentType: "text/event-stream",
      body: frames
        .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
        .join(""),
    });
  });
  return sent;
}

test("the person sees what will start, changes how it asks, and that is what starts", async ({
  page,
}) => {
  // Arrange
  const sent = await serve(page);
  await openSurface(page, "agents-cloud-agent");
  const card = page.getByRole("region", { name: "Freigabe" });
  await expect(card).toContainText("Cloud Agent starten");
  await expect(card.getByRole("textbox", { name: "Ziel" })).toHaveValue(
    input.goal,
  );
  await expect(card.getByRole("textbox", { name: "Repository" })).toHaveValue(
    input.repository,
  );
  await expect(card.getByRole("textbox", { name: "Branch" })).toHaveValue(
    input.branch,
  );
  const alone = card.getByRole("checkbox", {
    name: "Ohne Rückfragen bis zum Pull Request",
  });
  await expect(alone).not.toBeChecked();

  // Act
  await alone.check();
  await card.getByRole("button", { name: "Ausführen" }).click();

  // Assert: exactly the card, with the one change
  const started = page.getByRole("link", { name: "Login im Shop" });
  await expect(started).toHaveAttribute("href", STARTED);
  await expect(started).not.toHaveAttribute("target");
  expect(sent.decisions).toEqual([
    {
      sessionId: session,
      messageId: message,
      bundleId: bundle,
      decisions: [
        {
          id: action,
          approve: true,
          arguments: { ...input, withoutAsking: true },
        },
      ],
    },
  ]);
  expect(sent.questions).toHaveLength(1);
  expect(sent.questions[0]).toMatchObject({
    regenerate: true,
    toolMessageId: message,
  });
  // The decided card says it in words.
  await expect(card).toContainText("Ja");
  await expect(card.getByRole("button")).toHaveCount(0);
});

test("a start the person discards does not start", async ({ page }) => {
  const sent = await serve(page);
  await openSurface(page, "agents-cloud-agent");
  const card = page.getByRole("region", { name: "Freigabe" });

  await card.getByRole("button", { name: "Verwerfen" }).click();

  await expect(card).toContainText("Nicht ausgeführt");
  expect(sent.decisions[0]).toMatchObject({
    decisions: [{ id: action, approve: false }],
  });
});

test("the bot's message about a finished agent leads to it, beside its earlier answer", async ({
  page,
}) => {
  await serve(page);
  await openSurface(page, "agents-cloud-agent");

  await expect(page.getByText(/ist fertig\. Anbieter B/)).toBeVisible();
  await expect(page.getByText(/arbeitet jetzt daran/)).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Zum Cloud Agent" }),
  ).toHaveAttribute("href", `/app/cloud/${CLOUD_AGENT_IDS.report}`);
});

test("a room that stands open shows what the bot writes, without a reload", async ({
  page,
}) => {
  // Arrange: an answer is on the screen, saved under its own id
  await serve(page);
  const answer = "00000000-0000-4000-8000-0000000000aa";
  const saved = [
    {
      id: answer,
      role: "assistant",
      content: `Der Cloud Agent [Login im Shop](${STARTED}) arbeitet jetzt daran.`,
    },
  ];
  await page.route(`**/api/chat/threads/${session}`, (route) =>
    route.fulfill({
      json: { sessionId: session, title: "Shop", messages: saved },
    }),
  );
  await page.route("**/api/chat/stream", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body: [
        { type: "text", text: saved[0]!.content },
        { type: "done", messageId: answer, latencyMs: 300 },
      ]
        .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
        .join(""),
    }),
  );
  await openSurface(page, "agents-cloud-agent");
  const card = page.getByRole("region", { name: "Freigabe" });
  await card.getByRole("button", { name: "Ausführen" }).click();
  await expect(page.getByRole("link", { name: "Login im Shop" })).toBeVisible();

  // Act: the agent is done, and the person comes back to the page
  const comeBack = () =>
    page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  saved.push({
    id: "00000000-0000-4000-8000-0000000000ab",
    role: "assistant",
    content: "Der Cloud Agent ist fertig. Der Login geht wieder.",
  });
  const news = page.getByText("Der Login geht wieder.");
  await expect(async () => {
    await comeBack();
    await expect(news).toBeVisible({ timeout: 1000 });
  }).toPass();

  // Assert: once, however often the page looks
  await comeBack();
  await comeBack();
  await expect(news).toHaveCount(1);
});
