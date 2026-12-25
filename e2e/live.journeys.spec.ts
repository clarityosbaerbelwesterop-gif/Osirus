import { expect, test, type Page, type Route } from "@playwright/test";
import {
  LIVE_APPROVAL,
  LIVE_FRAMES,
  LIVE_GOAL,
  LIVE_MARKS,
  LIVE_SESSION,
  liveSession,
} from "../src/app/ui-fixtures/live-data";
import type { LiveEvent, LiveView } from "../src/lib/live/view";
import { horizontalOverflow, mockApis, openSurface } from "./support";

// Osirus Live from the goal to the result. The server is played here: the
// stream of a session is held open until the story goes on.

type Call = { path: string; body: unknown };

async function playServer(page: Page) {
  await mockApis(page);
  const calls: Call[] = [];
  /** What a request of the person is answered with, by its path. */
  const answers: Record<string, { status?: number; json: unknown }> = {
    "": {
      status: 201,
      json: { session: liveSession({ state: "starting", steps: 0, log: [] }) },
    },
  };
  let held: Route | null = null;
  const take = async (route: Route) => {
    const { pathname } = new URL(route.request().url());
    const path = pathname.replace("/api/live", "").replace(LIVE_SESSION, "*");
    if (path === "/*/stream") {
      held = route;
      return;
    }
    calls.push({ path, body: route.request().postDataJSON() });
    await route.fulfill(answers[path] ?? { status: 404, json: {} });
  };
  await page.route("**/api/live", take);
  await page.route("**/api/live/**", take);
  /** The page has asked for the next part and waits for it. */
  const listening = () => expect.poll(() => held !== null).toBe(true);
  return {
    calls,
    answers,
    listening,
    bodies: (path: string) =>
      calls.filter((call) => call.path === path).map(({ body }) => body),
    /** The next part of the stream; the page then asks for what follows. */
    async tell(...events: LiveEvent[]) {
      await listening();
      const route = held!;
      held = null;
      const again: LiveEvent = { type: "end", again: true };
      await route.fulfill({
        contentType: "text/event-stream",
        body: [...events, again]
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(""),
      });
    },
  };
}
type Server = Awaited<ReturnType<typeof playServer>>;

let revision = 1;
/** Each word about the session is newer than the one before. */
const now = (over: Partial<LiveView>): LiveEvent & { type: "session" } => ({
  type: "session",
  session: liveSession({ revision: ++revision, ...over }),
});

const goalBox = (page: Page) =>
  page.getByRole("textbox", { name: "Aufgabe", exact: true });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });

/** Typed again until the page is awake and takes the words. */
async function typeGoal(page: Page) {
  await expect(async () => {
    await goalBox(page).fill("");
    await goalBox(page).fill(LIVE_GOAL);
    await expect(button(page, "Starten")).toBeEnabled({ timeout: 1_000 });
  }).toPass();
}

/** Types a goal and starts; Osirus then stands on the first page. */
async function begin(page: Page, server: Server) {
  await typeGoal(page);
  await button(page, "Starten").click();
  await expect(page.getByText("Computer startet")).toBeVisible();
  await server.tell(now({ state: "acting", steps: 1 }), {
    type: "frame",
    ...LIVE_FRAMES.start,
  });
  await expect(page.getByText("Osirus arbeitet")).toBeVisible();
}

const picture = (page: Page, title: string) =>
  page.getByRole("img", { name: `Bild des Cloud-Computers: ${title}` });

/** The end of the picture that is on top right now. */
const onTop = (page: Page) =>
  page.evaluate(() => {
    const depth = (layer: Element) =>
      Number(getComputedStyle(layer).zIndex) || 0;
    const layers = [...document.querySelectorAll(".lv-frame")];
    const [top] = layers.sort((a, b) => depth(b) - depth(a));
    return top?.getAttribute("src")?.slice(-60);
  });

/** Where the tip of the pointer stands, in pixels of the cloud computer. */
const pointerAt = (page: Page) =>
  page.evaluate(() => {
    const stage = document.querySelector(".lv-stage")!.getBoundingClientRect();
    const tip = document.querySelector(".lv-glide-y")!.getBoundingClientRect();
    return {
      x: Math.round(((tip.left - stage.left) / stage.width) * 1024),
      y: Math.round(((tip.top - stage.top) / stage.height) * 640),
    };
  });

/** Two pictures later: what jumps has landed, what glides is on its way. */
const drawn = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );

test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

test("live: from a typed goal over the approval to the result", async ({
  page,
}) => {
  const server = await playServer(page);
  await openSurface(page, "live-start");

  await begin(page, server);
  expect(server.bodies("")).toEqual([{ goal: LIVE_GOAL, shape: "wide" }]);
  await expect(picture(page, "Stadtbibliothek Lindenau")).toBeVisible();

  // A step: the pointer goes to the button, then the next page is there.
  await server.tell(
    {
      type: "act",
      id: 2,
      kind: "click",
      text: "Klickt auf „Frage stellen“",
      at: LIVE_MARKS.ask,
    },
    { type: "frame", ...LIVE_FRAMES.form, shot: 2, after: 2 },
  );
  await expect(
    page
      .getByRole("complementary", { name: "Was gerade passiert" })
      .getByRole("status"),
  ).toContainText("Klickt auf „Frage stellen“");
  await expect
    .poll(() => pointerAt(page))
    .toEqual({ x: LIVE_MARKS.ask.x, y: LIVE_MARKS.ask.y });
  await expect(picture(page, "Frage an die Bibliothek")).toBeVisible();
  await expect.poll(() => onTop(page)).toBe(LIVE_FRAMES.form.image.slice(-60));

  // Before anything is sent, Osirus asks for exactly this click.
  await server.tell(now({ state: "waiting", pending: LIVE_APPROVAL }));
  const card = page.getByRole("article", {
    name: "Klick auf „Nachricht senden“",
  });
  await expect(card).toContainText("Osirus würde damit etwas abschicken.");
  await expect(card).toContainText("baerbel@example.com");
  await expect(page.getByText("Wartet auf dich")).toBeVisible();
  server.answers["/*/approval"] = {
    json: { session: now({ state: "acting" }).session },
  };
  await card.getByRole("button", { name: "Freigeben" }).click();
  await expect(card).toHaveCount(0);
  expect(server.bodies("/*/approval")).toEqual([
    { id: LIVE_APPROVAL.id, allowed: true },
  ]);

  await server.tell(
    { type: "frame", ...LIVE_FRAMES.done, shot: 3 },
    now({
      state: "done",
      result: {
        text: "Deine Frage ist angekommen.",
        url: LIVE_FRAMES.done.url,
      },
    }),
  );
  await expect(page.getByText("Deine Frage ist angekommen.")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Seite selbst öffnen" }),
  ).toHaveAttribute("href", LIVE_FRAMES.done.url);

  // The computer of this task goes before another one can start.
  server.answers["/*/stop"] = { json: {} };
  await button(page, "Neue Aufgabe").click();
  await expect(goalBox(page)).toHaveValue("");
  expect(server.bodies("/*/stop")).toHaveLength(1);
});

test("live: a refusal and a correction reach Osirus", async ({ page }) => {
  const server = await playServer(page);
  await openSurface(page, "live-start");
  await begin(page, server);

  await server.tell(now({ state: "waiting", pending: LIVE_APPROVAL }));
  server.answers["/*/approval"] = {
    json: { session: now({ state: "acting" }).session },
  };
  await button(page, "Ablehnen").click();
  await expect
    .poll(() => server.bodies("/*/approval"))
    .toEqual([{ id: LIVE_APPROVAL.id, allowed: false }]);

  server.answers["/*/say"] = {
    json: {
      session: now({
        log: [{ by: "person", text: "Du: „Frag erst nach dem Preis“" }],
      }).session,
    },
  };
  const box = page.getByLabel("Nachricht an Osirus");
  await box.fill("Frag erst nach dem Preis");
  await box.press("Enter");
  await expect(page.getByText("Du: „Frag erst nach dem Preis“")).toBeVisible();
  await expect(box).toHaveValue("");
  expect(server.bodies("/*/say")).toEqual([
    { text: "Frag erst nach dem Preis" },
  ]);
});

test("live: the person takes the controls, types a password and gives back", async ({
  page,
}) => {
  const server = await playServer(page);
  await openSurface(page, "live-start");
  await begin(page, server);

  server.answers["/*/control"] = {
    json: {
      session: now({ state: "person" }).session,
      frame: { ...LIVE_FRAMES.signin, shot: 2, field: null },
    },
  };
  await button(page, "Ich übernehme").click();
  await expect(page.getByText("Du steuerst")).toBeVisible();
  expect(server.bodies("/*/control")).toEqual([{ holder: "person" }]);
  await expect(page.getByLabel("Text in das Feld tippen")).toHaveAttribute(
    "type",
    "text",
  );

  // A click on the picture is a click at the same place of the computer.
  server.answers["/*/input"] = {
    json: {
      frame: { ...LIVE_FRAMES.signin, shot: 3 },
      asked: null,
      choices: null,
      problem: null,
    },
  };
  const hand = page.getByLabel(/^Bild des Cloud-Computers: klicken/);
  const size = (await hand.boundingBox())!;
  const { x, y } = LIVE_MARKS.password;
  await hand.click({
    position: { x: (x / 1024) * size.width, y: (y / 640) * size.height },
  });
  const inputs = () =>
    server
      .bodies("/*/input")
      .map((body) => (body as { input: Record<string, unknown> }).input);
  await expect.poll(inputs).toHaveLength(1);
  expect(inputs()[0]).toMatchObject({ do: "click" });
  expect(Math.abs((inputs()[0]!.x as number) - x)).toBeLessThanOrEqual(2);
  expect(Math.abs((inputs()[0]!.y as number) - y)).toBeLessThanOrEqual(2);

  // The keyboard goes to the computer, letter by letter and in order.
  await page.keyboard.type("geheim");
  await page.keyboard.press("Backspace");
  await expect
    .poll(() => inputs().at(-1))
    .toEqual({
      do: "key",
      key: "Backspace",
    });
  const typed = inputs().filter((input) => input.do === "text");
  expect(typed.map(({ text }) => text).join("")).toBe("geheim");

  // The same with a field, for a phone; a password shows as dots.
  const field = page.getByLabel("Geheimes in das Feld tippen");
  await expect(field).toHaveAttribute("type", "password");
  await field.fill("m4711");
  await button(page, "Eintippen").click();
  await expect
    .poll(() => inputs().at(-1))
    .toEqual({ do: "text", text: "m4711" });
  await expect(field).toHaveValue("");

  server.answers["/*/control"] = {
    json: { session: now({ state: "acting" }).session, frame: null },
  };
  await button(page, "Weiter mit Osirus").click();
  await expect(page.getByText("Osirus arbeitet")).toBeVisible();
  await expect(hand).toHaveCount(0);
  expect(server.bodies("/*/control").at(-1)).toEqual({ holder: "osirus" });
});

test("live: the goal and corrections by voice, and Stopp at once", async ({
  page,
}) => {
  const server = await playServer(page);
  await page.addInitScript(() => {
    Object.assign(window, {
      SpeechRecognition: class {
        start() {
          Object.assign(window, { ear: this });
        }
        stop() {}
      },
    });
  });
  const hear = (words: string, final: boolean) =>
    page.evaluate(
      ([transcript, isFinal]) => {
        const { ear } = window as unknown as {
          ear: { onresult: (event: unknown) => void };
        };
        ear.onresult({
          results: [Object.assign([{ transcript }], { isFinal })],
        });
      },
      [words, final] as const,
    );
  await openSurface(page, "live-start");

  // The words show while they are spoken, and nothing starts by itself.
  await button(page, "Sprechen").click();
  await expect(button(page, "Nicht mehr zuhören")).toBeVisible();
  await hear("Finde eine", false);
  await expect(goalBox(page)).toHaveValue("Finde eine");
  await hear("Finde eine blaue Tasse", true);
  await expect(goalBox(page)).toHaveValue("Finde eine blaue Tasse");
  expect(server.calls).toEqual([]);
  await begin(page, server);

  // A correction goes off as soon as it has been said.
  server.answers["/*/say"] = { json: { session: now({}).session } };
  await button(page, "Sprechen").click();
  await hear("Nimm lieber eine rote", true);
  await expect
    .poll(() => server.bodies("/*/say"))
    .toEqual([{ text: "Nimm lieber eine rote" }]);

  // "Stopp" counts before the sentence is over, and is no goal afterwards.
  server.answers["/*/stop"] = {
    json: {
      session: now({
        state: "ended",
        end: { reason: "stopped", text: "Du hast die Sitzung beendet." },
      }).session,
    },
  };
  await button(page, "Sprechen").click();
  await hear("Stopp", false);
  await expect(page.getByText("Du hast die Sitzung beendet.")).toBeVisible();
  await hear("Stopp", true);
  await button(page, "Neue Aufgabe").click();
  await expect(goalBox(page)).toHaveValue("");
});

test("live: without speech recognition there is no microphone, and typing works", async ({
  page,
}) => {
  const server = await playServer(page);
  await page.addInitScript(() => {
    for (const name of ["SpeechRecognition", "webkitSpeechRecognition"])
      Object.defineProperty(window, name, { value: undefined });
  });
  await openSurface(page, "live-start");

  await typeGoal(page);
  await expect(button(page, "Sprechen")).toHaveCount(0);
  await begin(page, server);
  await expect(page.getByLabel("Nachricht an Osirus")).toBeVisible();
  await expect(button(page, "Sprechen")).toHaveCount(0);
});

test("live: a used demo says so, keeps the goal and shows the plans", async ({
  page,
}) => {
  const server = await playServer(page);
  server.answers[""] = {
    status: 429,
    json: {
      error: "demo_used",
      message: "Die Demo von Osirus Live gibt es einmal in 24 Stunden.",
    },
  };
  await openSurface(page, "live-demo");

  await expect(page.getByText("Demo von Osirus Live")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Pläne ansehen" }),
  ).toHaveAttribute("href", "/app/settings#plan-heading");
  await typeGoal(page);
  await button(page, "Starten").click();
  await expect(page.getByText("einmal in 24 Stunden.")).toBeVisible();
  await expect(goalBox(page)).toHaveValue(LIVE_GOAL);
});

test("live: a broken line comes back by itself", async ({ page }) => {
  const server = await playServer(page);
  await openSurface(page, "live-start");
  await begin(page, server);
  // The page is on the line again before it is cut, and the line stays cut
  // until the page has said so.
  await server.listening();
  let cut = true;
  let refused = 0;
  await page.route(`**/api/live/${LIVE_SESSION}/stream`, (route) => {
    if (!cut) return route.fallback();
    refused += 1;
    return route.abort("connectionreset");
  });

  // The open request still belongs to the old line; this part ends it.
  await server.tell({ type: "thinking" });
  await expect(page.getByText("Die Verbindung ist kurz weg.")).toBeVisible();
  await expect.poll(() => refused).toBeGreaterThan(1);
  cut = false;
  await server.tell(now({ state: "waiting", pending: LIVE_APPROVAL }));

  await expect(button(page, "Freigeben")).toBeVisible();
  await expect(page.getByText("Die Verbindung ist kurz weg.")).toHaveCount(0);
});

test("live: on a phone the picture is on top and the controls are in reach", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const server = await playServer(page);
  await openSurface(page, "live-start");
  await begin(page, server);
  // Held upright, the cloud computer is upright as well.
  expect(server.bodies("")).toEqual([{ goal: LIVE_GOAL, shape: "tall" }]);

  await server.tell(now({ state: "waiting", pending: LIVE_APPROVAL }));
  const answer = button(page, "Freigeben");
  const stop = button(page, "Stopp");
  for (const control of [answer, stop]) {
    await expect(control).toBeInViewport({ ratio: 1 });
    // The card pops in: its size counts once it has come to rest.
    await expect
      .poll(async () => (await control.boundingBox())!.height)
      .toBeGreaterThanOrEqual(44);
  }
  const view = (await picture(page, "Stadtbibliothek Lindenau").boundingBox())!;
  expect(view.y + view.height).toBeLessThan((await answer.boundingBox())!.y);
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
});

test("live: with reduced motion nothing glides", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const server = await playServer(page);
  await openSurface(page, "live-start");
  await begin(page, server);

  await server.tell(
    {
      type: "act",
      id: 2,
      kind: "click",
      text: "Klickt auf „Frage stellen“",
      at: LIVE_MARKS.ask,
    },
    { type: "frame", ...LIVE_FRAMES.form, shot: 2, after: 2 },
  );
  await expect.poll(() => onTop(page)).toBe(LIVE_FRAMES.form.image.slice(-60));
  await drawn(page);

  expect(await pointerAt(page)).toEqual({
    x: LIVE_MARKS.ask.x,
    y: LIVE_MARKS.ask.y,
  });
  const moving = await page.evaluate(() =>
    document
      .getAnimations()
      .filter((one) => Number(one.effect?.getComputedTiming().duration) > 1)
      .flatMap((one) => (one.effect as KeyframeEffect).getKeyframes())
      .filter(({ transform }) => transform && transform !== "none"),
  );
  expect(moving).toEqual([]);
});
