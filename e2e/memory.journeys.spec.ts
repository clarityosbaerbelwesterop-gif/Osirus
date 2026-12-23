import { expect, test, type Page } from "@playwright/test";
import { VIEWPORTS, mockApis, openSurface } from "./support";

// What a bot remembers: the drawer in its room, and the hint under an answer.

const BOT = "11111111-1111-4111-8111-111111111111";
const API = `/api/agents/${BOT}/memories`;

type Memory = { id: string; fact: string; createdAt: string };
const memory = (id: string, fact: string): Memory => ({
  id,
  fact,
  createdAt: "2026-12-20T09:00:00.000Z",
});

/** The memory as the server keeps it, for one page. */
async function serveMemory(
  page: Page,
  input: { memories?: Memory[]; note?: string; offered?: boolean } = {},
) {
  const kept = {
    note: input.note ?? "",
    memories: input.memories ?? [],
    remembering: true,
    offered: input.offered ?? true,
  };
  const asked: Array<{ method: string; path: string; body: unknown }> = [];
  const log = (method: string, path: string, body: unknown) =>
    asked.push({ method, path, body });
  await page.route(`**${API}**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const body = request.postDataJSON() as {
      fact?: string;
      remembering?: boolean;
    } | null;
    if (method !== "GET") log(method, path, body);
    const id = path === API ? null : path.slice(API.length + 1);
    if (method === "PATCH" && body?.fact?.includes("Passwort"))
      return route.fulfill({
        status: 422,
        json: { message: "Das wird hier nicht gespeichert." },
      });
    if (method === "PATCH" && id)
      kept.memories = kept.memories.map((entry) =>
        entry.id === id ? { ...entry, fact: body!.fact! } : entry,
      );
    else if (method === "PATCH") kept.remembering = body!.remembering!;
    if (method === "DELETE")
      kept.memories = id
        ? kept.memories.filter((entry) => entry.id !== id)
        : [];
    return route.fulfill({ json: kept });
  });
  await page.route(`**/api/agents/${BOT}/projects`, (route) => {
    const body = route.request().postDataJSON() as { note: string };
    log("POST", "projects", body);
    kept.note = body.note;
    return route.fulfill({ json: {} });
  });
  return asked;
}

async function openMemory(page: Page) {
  await openSurface(page, "agents-room");
  await page.getByRole("button", { name: "Gedächtnis" }).click();
  const drawer = page.getByRole("dialog", { name: "Was Ada sich merkt" });
  await expect(drawer.getByLabel("Deine Notiz für Ada")).toBeVisible();
  return drawer;
}

test.describe("the memory of a bot", () => {
  test("a fact is changed and deleted, and the rest is forgotten at once", async ({
    page,
  }) => {
    await mockApis(page);
    page.on("dialog", (dialog) => void dialog.accept());
    const asked = await serveMemory(page, {
      memories: [
        memory("a", "Mag Tee."),
        memory("b", "Wohnt in Kiel."),
        memory("c", "Arbeitet mit Jana."),
      ],
    });
    const drawer = await openMemory(page);
    const list = drawer.getByRole("list", { name: "Gemerkt" });
    await expect(list.getByRole("listitem")).toHaveCount(3);

    await list.getByRole("button", { name: "Bearbeiten: Mag Tee." }).click();
    await list.getByLabel("Erinnerung ändern").fill("Mag Kaffee.");
    await list.getByRole("button", { name: "Speichern" }).click();
    await expect(list.getByText("Mag Kaffee.")).toBeVisible();

    await list.getByRole("button", { name: "Löschen: Wohnt in Kiel." }).click();
    await expect(list.getByText("Wohnt in Kiel.")).toHaveCount(0);

    await drawer.getByRole("button", { name: "Alles vergessen" }).click();
    await expect(drawer.getByText("Noch nichts gemerkt.")).toBeVisible();
    expect(asked).toEqual([
      { method: "PATCH", path: `${API}/a`, body: { fact: "Mag Kaffee." } },
      { method: "DELETE", path: `${API}/b`, body: null },
      { method: "DELETE", path: API, body: null },
    ]);
  });

  test("remembering is switched off and says what still counts", async ({
    page,
  }) => {
    await mockApis(page);
    const asked = await serveMemory(page);
    const drawer = await openMemory(page);
    await drawer.getByRole("switch", { name: "Neues merken" }).click();
    await expect(
      drawer.getByText("Ada merkt sich nichts Neues mehr."),
    ).toBeVisible();
    await expect(
      drawer.getByRole("switch", { name: "Neues merken" }),
    ).not.toBeChecked();
    expect(asked).toEqual([
      { method: "PATCH", path: API, body: { remembering: false } },
    ]);
  });

  test("the note by hand stands above and is saved", async ({ page }) => {
    await mockApis(page);
    const asked = await serveMemory(page, {
      memories: [memory("a", "Mag Tee.")],
    });
    const drawer = await openMemory(page);
    await drawer.getByLabel("Deine Notiz für Ada").fill("Immer in Euro");
    await drawer.getByRole("button", { name: "Notiz speichern" }).click();
    await expect(drawer.getByText("Notiz gespeichert.")).toBeVisible();
    expect(asked).toEqual([
      {
        method: "POST",
        path: "projects",
        body: { action: "note", note: "Immer in Euro" },
      },
    ]);
  });

  test("a refused change says why and keeps what was written", async ({
    page,
  }) => {
    await mockApis(page);
    await serveMemory(page, { memories: [memory("a", "Mag Tee.")] });
    const drawer = await openMemory(page);
    await drawer.getByRole("button", { name: "Bearbeiten: Mag Tee." }).click();
    await drawer.getByLabel("Erinnerung ändern").fill("Das Passwort ist x.");
    await drawer
      .getByRole("button", { name: "Speichern", exact: true })
      .click();
    await expect(drawer.getByRole("alert")).toHaveText(
      "Das wird hier nicht gespeichert.",
    );
    await expect(drawer.getByLabel("Erinnerung ändern")).toHaveValue(
      "Das Passwort ist x.",
    );
  });

  test("without kept facts on offer there is only the note", async ({
    page,
  }) => {
    await mockApis(page);
    await serveMemory(page, { offered: false, note: "Per Du." });
    const drawer = await openMemory(page);
    await expect(drawer.getByLabel("Deine Notiz für Ada")).toHaveValue(
      "Per Du.",
    );
    await expect(drawer.getByRole("switch")).toHaveCount(0);
  });

  test("on a phone the menu in the room opens it, and everything fits", async ({
    page,
  }) => {
    await page.setViewportSize(VIEWPORTS.phone);
    await mockApis(page);
    await serveMemory(page, {
      memories: [memory("a", `Mag ${"sehrlangeswort".repeat(12)}.`)],
    });
    await openSurface(page, "agents-room");
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "Mehr zu Ada" }).click();
    await page.getByRole("menuitem", { name: "Gedächtnis" }).click();
    const drawer = page.getByRole("dialog", { name: "Was Ada sich merkt" });
    await expect(drawer.getByRole("list", { name: "Gemerkt" })).toBeVisible();
    expect(
      await drawer.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
  });
});

test("the person can write on while the bot still reads, and take back what it kept", async ({
  page,
}) => {
  await mockApis(page);
  const asked = await serveMemory(page, {
    memories: [memory("a", "Mag Tee.")],
  });
  await page.addInitScript(() => {
    const real = window.fetch.bind(window);
    const line = (event: unknown) =>
      new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
    window.fetch = async (input, init) => {
      if (!String(input).endsWith("/api/chat/stream")) return real(input, init);
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const event of [
            {
              type: "start",
              sessionId: "77777777-7777-4777-8777-777777777777",
              title: "Tee",
              created: true,
              cached: false,
            },
            { type: "text", text: "Alles klar." },
            { type: "done", messageId: "answer-1", latencyMs: 5 },
          ])
            controller.enqueue(line(event));
          // The stream stays open until the test lets the bot finish.
          Object.assign(window, {
            finishReading: () => {
              controller.enqueue(
                line({
                  type: "memory",
                  facts: [{ id: "a", fact: "Mag Tee." }],
                }),
              );
              controller.close();
            },
          });
        },
      });
      return new Response(stream);
    };
  });
  await openSurface(page, "agents-room");
  const composer = page.getByRole("textbox").first();
  await composer.fill("Ich mag Tee.");
  await composer.press("Enter");
  await expect(page.getByText("Alles klar.")).toBeVisible();

  await composer.fill("Und noch etwas");
  await expect(page.getByRole("button", { name: "Senden" })).toBeEnabled();

  await page.evaluate("window.finishReading()");
  await expect(page.getByText("Gemerkt: Mag Tee.")).toBeVisible();
  await page.getByRole("button", { name: "Rückgängig: Mag Tee." }).click();
  await expect(page.getByText("Wieder vergessen.")).toBeVisible();
  expect(asked).toEqual([{ method: "DELETE", path: `${API}/a`, body: null }]);
});
