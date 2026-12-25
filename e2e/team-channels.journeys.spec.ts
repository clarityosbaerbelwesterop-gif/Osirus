import { expect, test, type Locator, type Page } from "@playwright/test";
import { ADAM, LEA, TARIK } from "../src/app/ui-fixtures/channel-data";
import type { ChannelSurface } from "../src/app/ui-fixtures/channel-surfaces";
import { GENERAL, id, serveChannels } from "./channel-server";
import {
  VIEWPORTS,
  horizontalOverflow,
  mockApis,
  openSurface,
} from "./support";

// The team's channels in the browser: writing, reading, threads and names.
// The routes are answered from memory (channel-server.ts); what they do is
// covered by tests/team-channels-*.test.ts against a real database.

test.use({ timezoneId: "Europe/Berlin", locale: "de-DE" });

const POST_MESSAGE = `POST /api/teams/channels/${GENERAL}/messages`;

async function openChannel(
  page: Page,
  surface: ChannelSurface = "team-channels",
) {
  await mockApis(page);
  const server = await serveChannels(page, surface);
  await openSurface(page, surface);
  return server;
}

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Nachricht an Allgemein" });
const messages = (page: Page) =>
  page.getByRole("region", { name: "Nachrichten in Allgemein" });
const thread = (page: Page) =>
  page.getByRole("complementary", { name: "Faden" });
const row = (page: Page, text: string) =>
  messages(page).locator(".channel-message", { hasText: text });

/** Where something stands in the window, to the pixel. */
const top = async (what: Locator) => (await what.boundingBox())!.y;

test.describe("writing", () => {
  test("one's own message stands there at once, and once only", async ({
    page,
  }) => {
    const server = await openChannel(page);
    let release = () => {};
    server.hold = new Promise((resolve) => (release = resolve));

    await field(page).fill("Ich habe ihn, liegt auf der Werkbank.");
    await field(page).press("Enter");

    await expect(row(page, "liegt auf der Werkbank")).toBeInViewport();
    await expect(messages(page).getByText("wird gesendet …")).toBeVisible();
    await expect(field(page)).toHaveValue("");
    await expect(field(page)).toBeFocused();

    release();
    await expect(messages(page).getByText("wird gesendet …")).toBeHidden();
    // Also after the next look, which brings the same message again.
    await page.waitForResponse(/channels\/changes/);
    await expect(row(page, "liegt auf der Werkbank")).toHaveCount(1);
  });

  test("a message that did not get through can be sent again, the same one", async ({
    page,
  }) => {
    const server = await openChannel(page);
    server.failing.set(POST_MESSAGE, "offline");
    await field(page).fill("Liegt auf der Werkbank.");
    await field(page).press("Enter");
    const failed = row(page, "Liegt auf der Werkbank.");
    await expect(failed).toContainText("Nicht gesendet. Keine Verbindung.");

    server.failing.clear();
    await failed.getByRole("button", { name: "Noch einmal senden" }).click();

    await expect(failed).not.toContainText("Nicht gesendet");
    await expect(failed).toHaveCount(1);
    const keys = server.posts().map((one) => (one.body as { key: string }).key);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  test("a failed message can be thrown away", async ({ page }) => {
    const server = await openChannel(page);
    server.failing.set(POST_MESSAGE, {
      status: 409,
      json: {
        error: "archived",
        message: "Dieser Kanal ist inzwischen archiviert.",
      },
    });
    await field(page).fill("Zu spät.");
    await field(page).press("Enter");
    await expect(row(page, "Zu spät.")).toContainText(
      "Nicht gesendet. Dieser Kanal ist inzwischen archiviert.",
    );

    await page.getByRole("button", { name: "Verwerfen" }).click();

    await expect(row(page, "Zu spät.")).toHaveCount(0);
  });

  test("names are offered while one types, by keyboard alone", async ({
    page,
  }) => {
    const server = await openChannel(page);
    const names = page.getByRole("listbox", { name: "Wen meinst du?" });

    await field(page).pressSequentially("Hallo @a");
    await expect(names.getByRole("option")).toHaveText([
      /Alle im Team/,
      /Adam Wegener/,
      /Tarik Aydin/,
    ]);
    const chosen = names.getByRole("option", { selected: true });
    await expect(chosen).toContainText("Alle im Team");
    await expect(field(page)).toHaveAttribute(
      "aria-activedescendant",
      (await chosen.getAttribute("id"))!,
    );

    await field(page).press("ArrowDown");
    await field(page).press("ArrowDown");
    await expect(chosen).toContainText("Tarik Aydin");
    await field(page).press("Enter");
    await expect(field(page)).toHaveValue("Hallo @Tarik Aydin ");
    await expect(names).toBeHidden();
    expect(server.posts()).toEqual([]);

    await field(page).pressSequentially("und @ad");
    await expect(names).toBeVisible();
    await field(page).press("Escape");
    await expect(names).toBeHidden();
    await expect(field(page)).toHaveValue("Hallo @Tarik Aydin und @ad");
  });

  test("a draft waits in its own place", async ({ page }) => {
    await openChannel(page);
    await field(page).fill("Noch nicht fertig");
    await page.getByRole("button", { name: /2 Antworten/ }).click();
    const answer = page.getByRole("textbox", { name: "Antwort im Faden" });
    await expect(answer).toBeFocused();
    await expect(answer).toHaveValue("");
    await answer.fill("Halb");

    await page.getByRole("button", { name: "Faden schließen" }).click();
    await expect(thread(page)).toBeHidden();
    await expect(field(page)).toHaveValue("Noch nicht fertig");

    await page.getByRole("button", { name: /2 Antworten/ }).click();
    await expect(answer).toHaveValue("Halb");
  });
});

test.describe("reading", () => {
  test("whoever reads further up stays there when something new arrives", async ({
    page,
  }) => {
    const server = await openChannel(page, "team-channels-history");
    await expect(row(page, "Eintrag 130.")).toBeInViewport();
    await messages(page).evaluate((box) => box.scrollBy(0, -1_200));
    const read = messages(page).locator(".channel-message:not(.x)").nth(30);
    const before = await top(read);

    server.say(700, ADAM, "Der Lieferwagen ist da.");
    const button = page.getByRole("button", { name: "Neue Nachrichten" });
    await expect(button).toBeVisible();

    expect(Math.abs((await top(read)) - before)).toBeLessThanOrEqual(1);
    await expect(row(page, "Der Lieferwagen ist da.")).not.toBeInViewport();
    // What was not seen is not marked as read either.
    expect(server.reads()).toEqual([]);

    await button.click();
    await expect(row(page, "Der Lieferwagen ist da.")).toBeInViewport();
    await expect(
      messages(page).getByText("Neu", { exact: true }),
    ).toBeVisible();
    await expect
      .poll(() => server.reads().map((one) => one.body))
      .toEqual([{ to: 131, threadId: null }]);
  });

  test("whoever stands at the end sees new messages come in", async ({
    page,
  }) => {
    const server = await openChannel(page, "team-channels-history");
    await expect(row(page, "Eintrag 130.")).toBeInViewport();

    server.say(700, ADAM, "Der Lieferwagen ist da.");

    await expect(row(page, "Der Lieferwagen ist da.")).toBeInViewport();
    await expect(
      page.getByRole("button", { name: "Neue Nachrichten" }),
    ).toBeHidden();
  });

  test("older messages come while scrolling up, and nothing jumps", async ({
    page,
  }) => {
    const server = await openChannel(page, "team-channels-history");
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/messages?before=*", async (route) => {
      await held;
      await route.fallback();
    });
    await messages(page).evaluate((box) => (box.scrollTop = -1e6));
    const first = row(page, "Eintrag 81.");
    await expect(first).toBeInViewport();
    await expect(messages(page).getByText("Wird geladen …")).toBeVisible();
    const before = await top(first);

    release();
    await expect(row(page, "Eintrag 31.")).toBeAttached();
    expect(Math.abs((await top(first)) - before)).toBeLessThanOrEqual(1);

    // On to the very beginning, which says that it is one.
    await expect(async () => {
      await messages(page).evaluate((box) => (box.scrollTop = -1e6));
      await expect(
        messages(page).getByText("Hier beginnt „Allgemein“."),
      ).toBeInViewport({ timeout: 500 });
    }).toPass();
    await expect(row(page, "Eintrag 1.").first()).toBeInViewport();
    const texts = await messages(page).locator(".channel-message").count();
    expect(texts).toBe(server.all.length);
  });

  test("a change and a deletion by somebody else arrive as well", async ({
    page,
  }) => {
    const server = await openChannel(page);
    const known = server.all.find((one) => one.body.startsWith("Wer hat"))!;
    const other = server.all.find((one) => one.body.startsWith("Neue Preise"))!;

    server.store({ ...known, body: "Hat sich erledigt.", edited: true });
    server.store({ ...other, body: "", deleted: true });

    await expect(row(page, "Hat sich erledigt.")).toContainText("bearbeitet");
    await expect(row(page, "Neue Preise")).toHaveCount(0);
    await expect(messages(page).getByText("Nachricht gelöscht")).toHaveCount(2);
  });

  test("nothing is asked from the background, and at once on coming back", async ({
    page,
  }) => {
    await openChannel(page);
    const look = /channels\/changes/;
    await page.waitForResponse(look);
    const turn = (hidden: boolean) =>
      page.evaluate((away) => {
        Object.defineProperty(document, "hidden", {
          configurable: true,
          get: () => away,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
    let looks = 0;
    page.on("request", (request) => {
      if (look.test(request.url())) looks += 1;
    });

    await turn(true);
    await page.waitForTimeout(6_000);
    expect(looks).toBe(0);

    await Promise.all([
      page.waitForRequest(look, { timeout: 1_000 }),
      turn(false),
    ]);
  });

  test("a line that breaks is said, and gone when it is back", async ({
    page,
  }) => {
    const server = await openChannel(page);
    const note = page.getByText("Keine Verbindung. Neues erscheint");
    await page.waitForResponse(/channels\/changes/);
    server.failing.set("GET /api/teams/channels/changes", "offline");
    await expect(note).toBeVisible({ timeout: 20_000 });

    server.failing.clear();

    await expect(note).toBeHidden({ timeout: 20_000 });
  });

  test("the mark at the channel goes once it was read", async ({ page }) => {
    await openChannel(page);
    const link = page.getByRole("link", { name: /^Allgemein/ });

    await expect(link).not.toContainText("@1");
    await expect(page.getByRole("link", { name: /^Werkstatt/ })).toContainText(
      "@1",
    );
  });
});

test.describe("a thread", () => {
  test("opens beside the channel, takes an answer and gives the focus back", async ({
    page,
  }) => {
    const server = await openChannel(page);
    const count = page.getByRole("button", { name: /2 Antworten/ });
    await count.click();
    await expect(thread(page)).toContainText("Die Reklamation übernehme ich.");

    const answer = page.getByRole("textbox", { name: "Antwort im Faden" });
    await expect(answer).toBeFocused();
    await answer.fill("Danke, Tarik.");
    await answer.press("Enter");
    await expect(thread(page)).toContainText("Danke, Tarik.");
    await expect(
      messages(page).getByRole("button", { name: /3 Antworten/ }),
    ).toBeVisible();
    expect(server.posts().map((one) => one.body)).toMatchObject([
      { threadId: id(1_040), body: "Danke, Tarik." },
    ]);

    await answer.press("Escape");
    await expect(thread(page)).toBeHidden();
    await expect(row(page, "was ist bis Freitag noch offen?")).toBeFocused();
  });

  test("goes with the way back, on a phone too", async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.phone);
    await openChannel(page);

    await page.getByRole("button", { name: /2 Antworten/ }).click();
    await expect(thread(page)).toBeVisible();
    await expect(messages(page)).toBeHidden();

    await page.goBack();
    await expect(thread(page)).toBeHidden();
    await expect(messages(page)).toBeVisible();
  });

  test("a new answer elsewhere is pointed to, also far from its message", async ({
    page,
  }) => {
    const server = await openChannel(page);
    server.say(700, TARIK, "Ich fahre morgen hin.", { threadId: id(1_040) });

    const count = messages(page).getByRole("button", { name: /3 Antworten/ });
    await expect(count).toContainText("Neu");
    await count.click();
    await expect(thread(page)).toContainText("Ich fahre morgen hin.");
    await expect(thread(page).getByText("Neu", { exact: true })).toBeVisible();
    await expect(count).not.toContainText("Neu");
  });
});

test.describe("one's own messages", () => {
  test("can be changed and deleted, and leave a place behind", async ({
    page,
  }) => {
    const server = await openChannel(page);
    server.say(700, LEA, "Liegt auf der Werkbank.");
    const own = page.locator(`[id="m-${id(1_700)}"]`);
    await expect(own).toBeVisible();
    const open = async (item: string) => {
      await own.hover();
      await own.getByRole("button", { name: /^Mehr zur Nachricht/ }).click();
      await page.getByRole("menuitem", { name: item }).click();
    };

    await open("Bearbeiten");
    const edit = page.getByRole("form", { name: "Nachricht bearbeiten" });
    await expect(edit.getByRole("textbox")).toBeFocused();
    await edit.getByRole("textbox").fill("Liegt im Büro.");
    await edit.getByRole("textbox").press("Enter");
    await expect(own).toContainText("Liegt im Büro.");
    await expect(own).toContainText("bearbeitet");
    await expect(own).toBeFocused();

    await open("Löschen");
    const ask = page.getByRole("alertdialog", { name: "Nachricht löschen?" });
    await ask.getByRole("button", { name: "Löschen" }).click();
    await expect(own).toHaveText(/Nachricht gelöscht/);
    await expect(ask).toBeHidden();
    await expect(own).toBeFocused();
  });
});

test.describe("a task from a message", () => {
  test("is made in a dialog and stands at the message from then on", async ({
    page,
  }) => {
    const server = await openChannel(page);
    const message = row(page, "Wer hat den Akkuschrauber?");
    const menu = message.getByRole("button", { name: /^Mehr zur Nachricht/ });
    const item = page.getByRole("menuitem", { name: "Aufgabe daraus machen" });
    await message.hover();
    await menu.click();
    await item.click();
    const dialog = page.getByRole("dialog", {
      name: "Aufgabe aus dieser Nachricht",
    });
    await expect(dialog.getByLabel("Titel")).toHaveValue(
      "Wer hat den Akkuschrauber?",
    );

    await dialog.getByLabel("Zuständig").selectOption({ label: "Tarik Aydin" });
    await dialog.getByLabel("Fällig am").fill("2099-01-05");
    server.failing.set("POST /api/teams/tasks", {
      status: 409,
      json: { error: "no_member", message: "Wähle jemand anderen." },
    });
    await dialog.getByRole("button", { name: "Aufgabe anlegen" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("Wähle jemand anderen.");
    server.failing.clear();
    await dialog.getByRole("button", { name: "Aufgabe anlegen" }).click();

    const task = message.getByRole("link", { name: /^Aufgabe: Wer hat/ });
    await expect(task).toContainText("Offen, Tarik Aydin");
    await expect(dialog).toBeHidden();
    await expect(task).toBeFocused();
    expect(server.posts().at(-1)!.body).toEqual({
      title: "Wer hat den Akkuschrauber?",
      detail:
        "Wer hat den Akkuschrauber?\nIch brauche ihn um drei im Lindenweg.",
      assigneeId: TARIK,
      dueOn: "2099-01-05",
      messageId: id(1_063),
    });
    // One task for a message.
    await menu.click();
    await expect(
      page.getByRole("menuitem", { name: "Im Faden antworten" }),
    ).toBeVisible();
    await expect(item).toHaveCount(0);
  });
});

test.describe("what was going on", () => {
  test("is summed up for whoever asks, and can be called off", async ({
    page,
  }) => {
    const server = await openChannel(page);
    server.recap = {
      text: "- **Tarik** fragt dich nach der Küchenfront.",
      read: 150,
      more: true,
    };
    let release = () => {};
    server.hold = new Promise((resolve) => (release = resolve));
    const button = page.getByRole("button", { name: "Was war los?" });
    const dialog = page.getByRole("dialog", { name: "Was war los?" });

    await button.click();
    await expect(dialog).toContainText("Osirus liest nach");
    await Promise.all([
      page.waitForEvent("requestfailed", (one) => one.url().endsWith("/recap")),
      dialog.getByRole("button", { name: "Abbrechen" }).click(),
    ]);
    await expect(dialog).toBeHidden();
    await expect(button).toBeFocused();

    release();
    await button.click();
    const text = dialog.getByRole("region", { name: "Zusammenfassung" });
    await expect(text).toContainText("Tarik fragt dich nach der Küchenfront.");
    await expect(text).toContainText("die neuesten 150 Nachrichten");
    await expect(text).toContainText("Von der KI geschrieben.");
    // Behind the last message Lea had read.
    expect(server.posts().at(-1)).toEqual({
      method: "POST",
      path: `/api/teams/channels/${GENERAL}/recap`,
      body: { after: 55 },
    });
  });

  test("says why there is none, and can be tried again", async ({ page }) => {
    const server = await openChannel(page);
    server.recap = { text: "- Nichts Wichtiges.", read: 3, more: false };
    server.failing.set(`POST /api/teams/channels/${GENERAL}/recap`, {
      status: 429,
      json: {
        error: "quota_exhausted",
        message: "Dein Kontingent ist aufgebraucht.",
      },
    });
    await page.getByRole("button", { name: "Was war los?" }).click();
    const dialog = page.getByRole("dialog", { name: "Was war los?" });
    await expect(dialog.getByRole("alert")).toHaveText(
      "Dein Kontingent ist aufgebraucht.",
    );

    server.failing.clear();
    await dialog.getByRole("button", { name: "Noch einmal versuchen" }).click();

    await expect(dialog).toContainText("Nichts Wichtiges.");
  });
});

test.describe("channels", () => {
  test("a new one says who reads along, and leads into it", async ({
    page,
  }) => {
    const server = await openChannel(page);
    await page.getByRole("button", { name: "Neuer Kanal" }).click();
    const dialog = page.getByRole("dialog", { name: "Neuer Kanal" });
    await expect(dialog).toContainText("Alle im Team lesen mit");

    await dialog.getByRole("button", { name: "Kanal anlegen" }).click();
    await expect(dialog).toContainText("Der Kanal braucht einen Namen.");
    expect(server.posts()).toEqual([]);

    await dialog.getByLabel("Name").fill("Fuhrpark");
    await Promise.all([
      page.waitForRequest((one) =>
        one.url().includes(`/app/team/channels/${id(600)}`),
      ),
      dialog.getByRole("button", { name: "Kanal anlegen" }).click(),
    ]);
    expect(server.posts()).toEqual([
      {
        method: "POST",
        path: "/api/teams/channels",
        body: { name: "Fuhrpark", purpose: "" },
      },
    ]);
  });

  test("a search leads to the message", async ({ page }) => {
    const server = await openChannel(page);
    server.found = [
      {
        id: id(1_010),
        channelId: GENERAL,
        threadId: null,
        position: 10,
        authorId: ADAM,
        byAi: false,
        createdAt: new Date().toISOString(),
        excerpt: [
          { text: "Die ", found: false },
          { text: "Eichenplatten", found: true },
          { text: " kommen am 8. Januar", found: false },
        ],
      },
    ];

    await page
      .getByRole("searchbox", { name: "In allen Kanälen suchen" })
      .fill("eiche");

    const found = page.getByRole("region", { name: "Suchergebnisse" });
    await expect(found.getByRole("status")).toHaveText("1 Treffer");
    await expect(found.getByRole("link")).toHaveAttribute(
      "href",
      `/app/team/channels/${GENERAL}?nachricht=${id(1_010)}`,
    );
    await expect(found.locator("mark")).toHaveText("Eichenplatten");
  });

  test("on a phone the list opens from the side", async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.phone);
    await openChannel(page);
    const button = page.getByRole("button", { name: /^Kanäle/ });
    await expect(button).toHaveAccessibleName("Kanäle, Neues in anderen");

    await button.click();
    const list = page.getByRole("dialog", { name: "Kanäle" });
    await expect(list.getByRole("link", { name: /^Einkauf/ })).toContainText(
      "3",
    );
    await list.getByRole("button", { name: "Schließen" }).click();
    await expect(button).toBeFocused();
  });

  for (const [name, viewport] of Object.entries(VIEWPORTS))
    test(`fits ${name}, with a thread open too`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await openChannel(page);
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
      await page.getByRole("button", { name: /2 Antworten/ }).click();
      await expect(thread(page)).toBeVisible();
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    });
});
