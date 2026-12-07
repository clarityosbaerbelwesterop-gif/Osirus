import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

// One real session on the live site, recorded as the landing page's product
// trailer (owner's request 2026-12-02: show Code and Bots at work). Sign-up
// with the age check, a question to Agents, a bot that computes on its own
// workspace (a sandboxed Linux environment) and answers from the real output,
// Code fixing a real bug in
// the demo project with the tests and the approvals, the prices. Nothing is
// staged: every answer, command and diff comes from the live service.
//
// Waiting (a model thinking, a sandbox starting) is sped up afterwards, and
// a "Zeitraffer" badge is on screen for exactly those stretches
// (trailer-out/speed.json, scripts/trailer-timelapse.mjs). A caption names
// each scene; a visible pointer shows where the person clicks. The test
// account is deleted at the end, also when a scene fails.

const base = process.env.PROD_BASE_URL ?? "https://osirus-ai.com";
const runId = process.env.GITHUB_RUN_ID ?? `${Date.now()}`;
const email = `trailer-${runId}@example.com`;
const password = randomBytes(24).toString("base64url");
const out = path.join(process.cwd(), "trailer-out");

type Cue = { start: number; end: number; text: string };
type Speed = { start: number; end: number; factor: number };

/** Pointer, caption, title card and time-lapse badge, on every page. */
const OVERLAY = () => {
  const install = () => {
    if (document.getElementById("trailer-pointer")) return;
    const style = document.createElement("style");
    style.textContent = `
      #trailer-pointer{position:fixed;z-index:2147483647;left:0;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:rgba(255,255,255,.92);box-shadow:0 0 0 2px rgba(37,99,235,.9),0 6px 18px rgba(0,0,0,.35);pointer-events:none;transition:transform .08s ease-out,opacity .2s;opacity:0}
      #trailer-pointer.down{transform:scale(.72)}
      #trailer-caption{position:fixed;z-index:2147483646;left:50%;bottom:34px;transform:translate(-50%,12px);max-width:min(88vw,980px);padding:14px 26px;border-radius:999px;background:rgba(9,12,20,.86);color:#fff;font:600 22px/1.3 system-ui,-apple-system,Segoe UI,sans-serif;letter-spacing:-.01em;text-align:center;box-shadow:0 18px 48px rgba(0,0,0,.4);opacity:0;transition:opacity .35s ease,transform .35s ease;pointer-events:none}
      #trailer-caption.on{opacity:1;transform:translate(-50%,0)}
      #trailer-caption small{display:block;margin-top:4px;font-weight:500;font-size:15px;opacity:.78}
      #trailer-card{position:fixed;inset:0;z-index:2147483645;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:radial-gradient(circle at 50% 40%,#16213d,#070a12 70%);color:#fff;font-family:system-ui,-apple-system,Segoe UI,sans-serif;opacity:0;transition:opacity .5s ease;pointer-events:none}
      #trailer-card.on{opacity:1}
      #trailer-card h1{margin:0;font-size:64px;letter-spacing:-.03em}
      #trailer-card p{margin:0;font-size:24px;opacity:.82}
      #trailer-speed{position:fixed;z-index:2147483646;top:18px;right:22px;padding:7px 14px;border-radius:999px;background:rgba(37,99,235,.92);color:#fff;font:700 15px/1 system-ui,-apple-system,Segoe UI,sans-serif;letter-spacing:.01em;box-shadow:0 8px 24px rgba(0,0,0,.35);opacity:0;transition:opacity .2s;pointer-events:none}
      #trailer-speed.on{opacity:1}
    `;
    document.documentElement.append(style);
    const pointer = document.createElement("div");
    pointer.id = "trailer-pointer";
    const caption = document.createElement("div");
    caption.id = "trailer-caption";
    const card = document.createElement("div");
    card.id = "trailer-card";
    const speed = document.createElement("div");
    speed.id = "trailer-speed";
    document.documentElement.append(card, caption, speed, pointer);
    document.addEventListener(
      "mousemove",
      (event) => {
        pointer.style.left = `${event.clientX}px`;
        pointer.style.top = `${event.clientY}px`;
        pointer.style.opacity = "1";
      },
      true,
    );
    document.addEventListener(
      "mousedown",
      () => pointer.classList.add("down"),
      true,
    );
    document.addEventListener(
      "mouseup",
      () => pointer.classList.remove("down"),
      true,
    );
  };
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", install);
  else install();
};

let context: BrowserContext;
let page: Page;
let started = 0;
let signedUp = false;
let finished = false;
/** The Code run of the recording, for its timeline in the job log. */
let codeRun: string | null = null;
const cues: Cue[] = [];
const speeds: Speed[] = [];
let speeding: Speed | null = null;

const seconds = () => (Date.now() - started) / 1000;

async function caption(text: string, detail = "") {
  const last = cues.at(-1);
  if (last && last.end === Infinity) last.end = seconds();
  if (!text) {
    await page.evaluate(() =>
      document.getElementById("trailer-caption")?.classList.remove("on"),
    );
    return;
  }
  cues.push({
    start: seconds(),
    end: Infinity,
    text: detail ? `${text} – ${detail}` : text,
  });
  await page.evaluate(
    ([title, small]) => {
      const node = document.getElementById("trailer-caption");
      if (!node) return;
      node.classList.remove("on");
      node.innerHTML = "";
      node.append(document.createTextNode(title));
      if (small) {
        const line = document.createElement("small");
        line.textContent = small;
        node.append(line);
      }
      requestAnimationFrame(() => node.classList.add("on"));
    },
    [text, detail],
  );
}

/** From here the recording is sped up by `factor`, with the badge on screen. */
async function fastForward(factor: number) {
  if (speeding) return;
  speeding = { start: seconds(), end: Infinity, factor };
  await page
    .evaluate(() => {
      const node = document.getElementById("trailer-speed");
      if (!node) return;
      // No factor: the time-lapse script may speed a long wait up further
      // (scripts/trailer-timelapse.mjs MAX_STRETCH_S).
      node.textContent = "Zeitraffer";
      node.classList.add("on");
    })
    .catch(() => undefined);
}

/** Back to real time. */
async function realTime() {
  if (!speeding) return;
  await page
    .evaluate(() =>
      document.getElementById("trailer-speed")?.classList.remove("on"),
    )
    .catch(() => undefined);
  // The badge fades in 0.2 s; it leaves the sped-up stretch with it.
  await page.waitForTimeout(250);
  speeding.end = seconds();
  if (speeding.end - speeding.start > 1) speeds.push(speeding);
  speeding = null;
}

/** A full-screen title card. The closing card stays up: the video ends on it. */
async function card(
  title: string,
  line: string,
  holdMs: number,
  { fadeOut = true } = {},
) {
  await page.evaluate(
    ([heading, text]) => {
      const node = document.getElementById("trailer-card");
      if (!node) return;
      node.innerHTML = "";
      const h1 = document.createElement("h1");
      h1.textContent = heading;
      const p = document.createElement("p");
      p.textContent = text;
      node.append(h1, p);
      node.classList.add("on");
    },
    [title, line],
  );
  await page.waitForTimeout(holdMs);
  if (!fadeOut) return;
  await page.evaluate(() =>
    document.getElementById("trailer-card")?.classList.remove("on"),
  );
  await page.waitForTimeout(500);
}

async function typeInto(selector: string, text: string, delay = 28) {
  const field = page.locator(selector);
  await field.click();
  await field.pressSequentially(text, { delay });
}

async function pause(ms: number) {
  await page.waitForTimeout(ms);
}

/** Where the recording is, for the job log. */
function scene(name: string) {
  console.log(`[${seconds().toFixed(1)} s] ${name}`);
}

/**
 * Moves the visible pointer onto an element, then clicks it. Bounded: the
 * live page re-renders while a run works, and an element that went away
 * left the recording waiting until the job's timeout (2026-12-07).
 */
async function press(target: ReturnType<Page["locator"]>) {
  await target.scrollIntoViewIfNeeded({ timeout: 10_000 });
  await target.hover({ timeout: 10_000 });
  await pause(280);
  await target.click({ timeout: 10_000 });
}

test.beforeAll(async ({ browser }) => {
  mkdirSync(out, { recursive: true });
  context = await browser.newContext({
    // The site's CSP admits only nonce'd <style> elements, so the overlay's
    // own stylesheet needs the bypass. It applies to this recording browser
    // only; the site and its headers stay as they are.
    bypassCSP: true,
    viewport: { width: 1280, height: 720 },
    colorScheme: "dark",
    locale: "de-DE",
    timezoneId: "Europe/Berlin",
    recordVideo: { dir: out, size: { width: 1280, height: 720 } },
  });
  await context.addInitScript(OVERLAY);
  // The cookie banner stays out of the picture: only necessary cookies.
  await context.addCookies([
    { name: "osirus-consent", value: "necessary", url: base },
  ]);
  page = await context.newPage();
  started = Date.now();
  // Where the recording browser is, with the time: 2026-12-07 it ended up
  // on the Agents home in the middle of the Code run, and nothing said when.
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame())
      console.log(`[${seconds().toFixed(1)} s] at ${frame.url()}`);
  });
});

test.afterAll(async ({ browser }) => {
  if (!finished)
    await page
      .screenshot({ path: path.join(out, "failure.png") })
      .catch(() => undefined);
  if (speeding) await realTime();
  if (signedUp) {
    // Deleting an account needs a sign-in from the last 15 minutes and the
    // recording runs longer (403 on 2026-12-07, the account was left): sign
    // in again first, in a browser that is not being recorded.
    const fresh = await browser.newContext({ baseURL: base });
    const again = await fresh.newPage();
    try {
      await again.goto("/auth/sign-in");
      await again.locator('input[name="email"]').fill(email);
      await again.locator('input[name="password"]').fill(password);
      await again
        .getByRole("button", { name: "Anmelden", exact: true })
        .click();
      await again.waitForURL(/\/app(\/|$|\?)/, { timeout: 60_000 });
    } catch {
      // The delete below reports what happened.
    }
    // The Code run's timeline, read before the account (and the run) is
    // gone: what the server did, and when.
    if (codeRun) {
      const snapshot = (await again.request
        .get(`/api/runtime/${codeRun}`)
        .then((response) => response.json())
        .catch(() => null)) as {
        run?: { status?: string };
        events?: Array<{ type: string; summary: string; at: string }>;
      } | null;
      console.log(
        [
          `Code run ${codeRun}: ${snapshot?.run?.status ?? "unreadable"}`,
          ...(snapshot?.events ?? []).map(
            (event) =>
              `  ${event.at} ${event.type}: ${event.summary.slice(0, 120)}`,
          ),
        ].join("\n"),
      );
    }
    const deleted = await again.request
      .fetch("/api/account", {
        method: "DELETE",
        headers: { origin: base, "content-type": "application/json" },
        data: JSON.stringify({ confirm: "LÖSCHEN" }),
      })
      .catch(() => null);
    console.log(
      `Test account delete: HTTP ${deleted?.status() ?? "unreachable"}`,
    );
    await fresh.close();
  }
  const total = seconds();
  const video = page.video();
  await context.close();
  if (video) {
    const file = await video.path();
    renameSync(file, path.join(out, "osirus-trailer.webm"));
  }
  const last = cues.at(-1);
  if (last && last.end === Infinity) last.end = total;
  const stamp = (value: number) => {
    const ms = Math.max(0, Math.round(value * 1000));
    const h = String(Math.floor(ms / 3_600_000)).padStart(2, "0");
    const m = String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, "0");
    const s = String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0");
    return `${h}:${m}:${s}.${String(ms % 1000).padStart(3, "0")}`;
  };
  writeFileSync(
    path.join(out, "osirus-trailer.de.vtt"),
    `WEBVTT\n\n${cues
      .map(
        (cue, index) =>
          `${index + 1}\n${stamp(cue.start)} --> ${stamp(cue.end)}\n${cue.text}\n`,
      )
      .join("\n")}`,
  );
  writeFileSync(
    path.join(out, "speed.json"),
    `${JSON.stringify({ total, speeds }, null, 2)}\n`,
  );
});

test("Osirus at work, recorded on the live site", async () => {
  await page.goto("/");
  await card("Osirus", "Dein KI-Team mit Freigabeknopf", 2_400);
  await caption("Osirus", "Chat, Bots und Code in einem Arbeitsbereich");
  await page.mouse.move(640, 360);
  await page.mouse.wheel(0, 420);
  await pause(1_400);

  // 1. Sign-up, with the age check.
  scene("sign-up");
  await page.goto("/auth/sign-up");
  await caption("Konto in einer Minute", "mit Altersbestätigung ab 18");
  await typeInto('input[name="name"]', "Mia Beispiel", 22);
  await typeInto('input[name="email"]', email, 10);
  await page.locator('input[name="password"]').fill(password);
  await page.locator('input[name="birthDate"]').fill("1990-05-17");
  await page.locator("#accept-terms").click();
  await page.locator("#accept-privacy").click();
  await pause(400);
  await press(page.getByRole("button", { name: "Konto erstellen" }));
  await page.waitForURL(/\/app(\/|$|\?)/, { timeout: 60_000 });
  signedUp = true;
  // The introduction opens by itself on the app pages until it is skipped,
  // sometimes a moment after a page loaded: live 2026-12-07 it opened over
  // the Code page and took every click for 30 minutes. Whenever it is in the
  // way, it is skipped.
  await page.addLocatorHandler(
    page.getByRole("button", { name: "Überspringen" }),
    async (skip) => {
      await skip.click();
    },
  );

  // 2. Agents: a question, an answer.
  scene("agents");
  await caption("Agents: einfach fragen", "Osirus wählt das Modell selbst");
  const composer = page.getByRole("textbox", { name: "Nachricht" });
  await composer.click();
  await composer.pressSequentially(
    "Erkläre in zwei kurzen Sätzen, was ein Pull Request ist.",
    { delay: 24 },
  );
  await composer.press("Enter");
  await fastForward(4);
  await expect(page.locator(".ac-actions").last()).toBeVisible({
    timeout: 120_000,
  });
  await realTime();
  await pause(1_800);

  // 3. A bot computing for real in its own workspace.
  scene("bot");
  await page.goto("/app/agents");
  await caption("Bots: dein Team aus Spezialisten", "jeder mit eigener Rolle");
  // A click before the page is interactive does nothing: click until the
  // form is really open (the button toggles it, so only while it is shut).
  const newBot = page.getByRole("button", { name: "Neuer Bot" });
  const form = page.getByRole("form", { name: "Neuer Bot" });
  await newBot.hover();
  await pause(300);
  await expect(async () => {
    if (!(await form.isVisible())) await newBot.click();
    await expect(form).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 45_000 });
  await form
    .getByRole("textbox", { name: "Name des Bots" })
    .pressSequentially("Ada", { delay: 90 });
  await form
    .getByRole("combobox", { name: "Rolle des Bots" })
    .selectOption({ label: "Research Analyst" });
  await pause(500);
  await press(form.getByRole("button", { name: "Bot anlegen und chatten" }));
  await page.waitForURL(/\/app\/agents\/[0-9a-f-]{36}/, { timeout: 30_000 });
  await caption(
    "Ada rechnet in ihrem eigenen Arbeitsbereich",
    "mit Python, statt zu raten",
  );
  const botComposer = page.getByRole("textbox", { name: "Nachricht" });
  await botComposer.click();
  await botComposer.pressSequentially(
    "Berechne mit Python die ersten 20 Fibonacci-Zahlen und ihre Summe.",
    { delay: 22 },
  );
  await botComposer.press("Enter");
  await fastForward(6);
  const step = page.locator(".ac-computer-step").first();
  await expect(step).toBeVisible({ timeout: 150_000 });
  await expect(
    page.locator(".ac-computer-step .ac-computer-ok").first(),
  ).toBeVisible({ timeout: 150_000 });
  await realTime();
  await caption("Befehl ausgeführt, Ausgabe geprüft", "in Adas Arbeitsbereich");
  await step.scrollIntoViewIfNeeded();
  await pause(2_600);
  await fastForward(4);
  await expect(page.locator(".ac-actions").last()).toBeVisible({
    timeout: 150_000,
  });
  await realTime();
  await caption("Die Antwort stammt aus der echten Ausgabe");
  await page.locator(".ac-answer").last().scrollIntoViewIfNeeded();
  await pause(2_800);

  // 4. Code fixes a real bug in the demo project: tests, diff, approvals.
  scene("code");
  await page.goto("/app/coding");
  await caption(
    "Code: echte Aufgaben in deinem Repository",
    "hier im Demo-Projekt, ganz ohne GitHub",
  );
  // Selected until the page has taken it (branch "main", task filled in).
  await expect(async () => {
    await page
      .getByLabel("Repository")
      .selectOption({ label: "Demo-Projekt (ohne GitHub)" });
    await expect(page.getByLabel("Branch")).toHaveValue("main", {
      timeout: 2_000,
    });
  }).toPass({ timeout: 45_000 });
  await pause(1_400);
  await caption(
    "Aufgabe: Die Tests schlagen fehl",
    "finde den Fehler, behebe ihn, teste erneut",
  );
  await pause(1_600);
  const startResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/runtime") &&
      response.request().method() === "POST",
    { timeout: 60_000 },
  );
  await press(page.getByRole("button", { name: "Start" }));
  const startedRun = await startResponse;
  codeRun = startedRun.headers()["x-osirus-run-id"] ?? null;
  const codeSession = startedRun.headers()["x-osirus-session-id"] ?? "";
  await caption("Code liest, testet und plant", "jeder Schritt live");
  const codeFrom = seconds();
  await fastForward(8);

  const done = page.locator('[aria-label="Lauf: Fertig"]');
  const failed = page.locator('[aria-label="Lauf: Nicht abgeschlossen"]');
  const allow = page
    .getByRole("button", { name: /^(Erlauben|Freigeben)$/ })
    .first();
  const confirm = page.getByRole("button", {
    name: "Freigeben und fortfahren",
  });
  // The free models' pace varies a lot (live 2026-12-07: over a minute a
  // step); the waiting is squeezed in the time-lapse, so only the workflow's
  // own timeout bounds it.
  const deadline = Date.now() + 18 * 60_000;
  let approvals = 0;
  let diffShown = false;
  let poster = false;
  while (Date.now() < deadline) {
    if (!new URL(page.url()).pathname.startsWith("/app/coding")) {
      console.log(
        `[${seconds().toFixed(1)} s] left the Code page for ${page.url()}; back to the run`,
      );
      await page.goto(`/app/coding?session=${codeSession}`);
      continue;
    }
    if (await done.count()) break;
    if (await failed.count())
      throw new Error("The Code run ended without finishing.");
    if (await allow.isVisible().catch(() => false)) {
      await realTime();
      scene(`code: approval ${approvals + 1}`);
      const diff = page.locator(".intent-diff, .diff-add").first();
      if (!diffShown && (await diff.isVisible().catch(() => false))) {
        diffShown = true;
        await caption(
          "Erst der Diff, dann deine Freigabe",
          "du siehst genau, was sich ändert",
        );
        await diff.scrollIntoViewIfNeeded();
        await pause(1_200);
        if (!poster) {
          poster = true;
          await page.screenshot({
            path: path.join(out, "osirus-trailer-poster.png"),
          });
        }
        await pause(1_800);
      } else if (approvals === 0) {
        await caption(
          "Jeder Befehl, jede Änderung",
          "erst nach deiner Freigabe",
        );
        await pause(2_000);
      } else {
        await pause(700);
      }
      // Gone in the meantime (decided, or the list re-rendered): look again,
      // sped up like any other waiting. Without it the rest of the run
      // played in real time (2:20 of a 3:48 trailer, 2026-12-07).
      if (
        !(await press(allow).then(
          () => true,
          () => false,
        ))
      ) {
        await fastForward(8);
        continue;
      }
      if (await confirm.isVisible({ timeout: 1_000 }).catch(() => false))
        await confirm.click({ timeout: 10_000 }).catch(() => undefined);
      approvals += 1;
      // The diff's caption belongs to the diff, not to the work after it.
      await caption(
        "Code arbeitet weiter",
        "testet und prüft – jeder Schritt live",
      );
      await fastForward(8);
      continue;
    }
    await page.waitForTimeout(400);
  }
  await expect(done).toHaveCount(1, { timeout: 1_000 });
  await realTime();
  console.log(`Code run finished after ${approvals} approvals.`);
  // Only the approvals play in real time; every wait is sped up. A trailer
  // whose Code part drags is not one to publish.
  const codeTo = seconds();
  const sped = speeds
    .filter((stretch) => stretch.start >= codeFrom)
    .reduce((sum, stretch) => sum + (stretch.end - stretch.start), 0);
  const realCode = codeTo - codeFrom - sped;
  console.log(
    `Code part: ${(codeTo - codeFrom).toFixed(1)} s recorded, ${realCode.toFixed(1)} s of it in real time.`,
  );
  expect(realCode, "the Code part's waiting must be sped up").toBeLessThan(45);
  await caption("Fertig: Tests grün", "der Fehler ist behoben");
  if (!poster)
    await page.screenshot({
      path: path.join(out, "osirus-trailer-poster.png"),
    });
  await pause(3_200);

  // 5. Prices.
  scene("prices");
  await page.goto("/preise");
  await caption("Transparente Preise", "kostenlos starten, monatlich kündbar");
  await page.mouse.move(640, 300);
  await pause(1_400);
  await page.mouse.wheel(0, 520);
  await pause(1_400);

  await page.goto("/");
  await caption("");
  await card("Osirus", "Kostenlos starten auf osirus-ai.com", 3_000, {
    fadeOut: false,
  });
  finished = true;
});
