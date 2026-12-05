import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

// One real session on the live site, recorded as the landing page's product
// trailer: sign-up with the age check, a question to Agents, a bot that
// works in its own workspace, Code, the prices. A caption names each
// scene; a visible pointer shows where the person clicks. The test email
// is blurred wherever it shows (form and sidebar). The test account
// is deleted at the end, also when a scene fails. Nothing secret is logged.

const base = process.env.PROD_BASE_URL ?? "https://osirus-ai.com";
const runId = process.env.GITHUB_RUN_ID ?? `${Date.now()}`;
const email = `trailer-${runId}@example.com`;
const password = randomBytes(24).toString("base64url");
const out = path.join(process.cwd(), "trailer-out");

type Cue = { start: number; end: number; text: string };

/** Pointer and caption, installed on every page the recording opens. */
const OVERLAY = () => {
  const install = () => {
    if (document.getElementById("trailer-pointer")) return;
    const style = document.createElement("style");
    style.textContent = `
      #trailer-pointer{position:fixed;z-index:2147483647;left:0;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:rgba(255,255,255,.92);box-shadow:0 0 0 2px rgba(37,99,235,.9),0 6px 18px rgba(0,0,0,.35);pointer-events:none;transition:transform .08s ease-out,opacity .2s;opacity:0}
      #trailer-pointer.down{transform:scale(.72)}
      input[name="name"],input[name="email"],.account-email{filter:blur(7px)}
      #trailer-caption{position:fixed;z-index:2147483646;left:50%;bottom:34px;transform:translate(-50%,12px);max-width:min(88vw,980px);padding:14px 26px;border-radius:999px;background:rgba(9,12,20,.86);color:#fff;font:600 22px/1.3 system-ui,-apple-system,Segoe UI,sans-serif;letter-spacing:-.01em;text-align:center;box-shadow:0 18px 48px rgba(0,0,0,.4);opacity:0;transition:opacity .35s ease,transform .35s ease;pointer-events:none}
      #trailer-caption.on{opacity:1;transform:translate(-50%,0)}
      #trailer-caption small{display:block;margin-top:4px;font-weight:500;font-size:15px;opacity:.78}
      #trailer-card{position:fixed;inset:0;z-index:2147483645;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:radial-gradient(circle at 50% 40%,#16213d,#070a12 70%);color:#fff;font-family:system-ui,-apple-system,Segoe UI,sans-serif;opacity:0;transition:opacity .5s ease;pointer-events:none}
      #trailer-card.on{opacity:1}
      #trailer-card h1{margin:0;font-size:64px;letter-spacing:-.03em}
      #trailer-card p{margin:0;font-size:24px;opacity:.82}
    `;
    document.documentElement.append(style);
    const pointer = document.createElement("div");
    pointer.id = "trailer-pointer";
    const caption = document.createElement("div");
    caption.id = "trailer-caption";
    const card = document.createElement("div");
    card.id = "trailer-card";
    document.documentElement.append(card, caption, pointer);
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
const cues: Cue[] = [];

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
});

test.afterAll(async () => {
  if (signedUp) {
    const deleted = await page.request
      .fetch("/api/account", {
        method: "DELETE",
        headers: { origin: base, "content-type": "application/json" },
        data: JSON.stringify({ confirm: "LÖSCHEN" }),
      })
      .catch(() => null);
    console.log(
      `Test account delete: HTTP ${deleted?.status() ?? "unreachable"}`,
    );
  }
  const video = page.video();
  await context.close();
  if (video) {
    const file = await video.path();
    renameSync(file, path.join(out, "osirus-trailer.webm"));
  }
  const last = cues.at(-1);
  if (last && last.end === Infinity) last.end = seconds();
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
});

test("Osirus in use, recorded on the live site", async () => {
  await page.goto("/");
  await card("Osirus", "Dein KI-Team mit Freigabeknopf", 2_600);
  await caption("Osirus", "Chat, Bots und Code in einem Arbeitsbereich");
  await page.mouse.move(640, 360);
  await page.mouse.wheel(0, 420);
  await pause(1_600);
  await page.mouse.wheel(0, -420);
  await pause(600);

  // 1. Sign-up, with the age check.
  await page.goto("/auth/sign-up");
  await caption("Konto in einer Minute", "mit Altersbestätigung ab 18");
  await typeInto('input[name="name"]', "Mia");
  await typeInto('input[name="email"]', email, 12);
  await page.locator('input[name="password"]').fill(password);
  await page.locator('input[name="birthDate"]').fill("1990-05-17");
  await page.locator("#accept-terms").click();
  await page.locator("#accept-privacy").click();
  await pause(500);
  await page.getByRole("button", { name: "Konto erstellen" }).click();
  await page.waitForURL(/\/app(\/|$|\?)/, { timeout: 60_000 });
  signedUp = true;
  const tour = page.getByRole("dialog");
  if (await tour.isVisible().catch(() => false)) {
    await caption("Eine kurze Einführung zeigt, was wo ist");
    await pause(1_800);
    await tour.getByRole("button", { name: "Überspringen" }).click();
  }

  // 2. Agents: a question, an answer.
  await caption(
    "Agents: einfach fragen",
    "Osirus wählt das passende Modell selbst",
  );
  const composer = page.getByRole("textbox", { name: "Nachricht" });
  await composer.click();
  await composer.pressSequentially(
    "Erkläre in drei kurzen Sätzen, was ein Pull Request ist.",
    { delay: 30 },
  );
  await pause(300);
  await composer.press("Enter");
  await expect(page.locator(".ac-answer").last()).not.toBeEmpty({
    timeout: 120_000,
  });
  await expect(page.locator(".ac-actions").last()).toBeVisible({
    timeout: 120_000,
  });
  await pause(2_500);
  await page.screenshot({ path: path.join(out, "osirus-trailer-poster.png") });

  // 3. Bots, each with its own workspace.
  await page.goto("/app/agents");
  await caption(
    "Bots: Spezialisten mit eigener Rolle",
    "und eigenem Arbeitsbereich",
  );
  await pause(2_200);

  // 4. Code.
  await page.goto("/app/coding");
  await caption(
    "Code: Aufgaben in deinem GitHub-Repository",
    "jede Änderung erst nach deiner Freigabe",
  );
  // A fresh test account has no GitHub yet: show where it gets connected.
  const connect = page
    .locator(".composer-error")
    .getByRole("link", { name: "GitHub verbinden" });
  if (
    await connect
      .waitFor({ state: "visible", timeout: 6_000 })
      .then(() => true)
      .catch(() => false)
  ) {
    await pause(600);
    await connect.hover();
  }
  await pause(3_200);

  // 5. Prices and trust.
  await page.goto("/preise");
  await caption("Transparente Preise", "kostenlos starten, monatlich kündbar");
  await page.mouse.move(640, 300);
  await pause(1_800);
  await page.mouse.wheel(0, 520);
  await pause(1_800);
  await page.goto("/legal/unterauftragsverarbeiter");
  await caption(
    "Gespeichert in Frankfurt",
    "jeder Datenfluss offen beschrieben",
  );
  await pause(2_400);

  await page.goto("/");
  await caption("");
  await card("Osirus", "Kostenlos starten auf osirus-ai.com", 3_000, {
    fadeOut: false,
  });
});
