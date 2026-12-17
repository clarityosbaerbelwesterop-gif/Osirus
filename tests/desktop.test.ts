import { describe, it, expect, vi } from "vitest";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DESKTOP_SCRIPT } from "../src/lib/agents/desktop-script";
import { desktopName, desktopSchema, desktop } from "../src/lib/agents/desktop";
import type { SandboxDriver } from "../src/lib/sandbox/driver";
vi.mock("server-only", () => ({}));
describe("private live browser", () => {
  it("does not grant a bot channel to clients or start a machine to poll", async () => {
    expect(
      desktopSchema.safeParse({ action: "bot", url: "https://example.org" })
        .success,
    ).toBe(false);
    expect(desktopSchema.safeParse({ action: "takeover" }).success).toBe(false);
    expect(
      desktopSchema.safeParse({ action: "click", x: 1024, y: 0 }).success,
    ).toBe(false);
    expect(desktopName("a", "w", "b")).not.toBe(desktopName("c", "w", "b"));
    const driver = {
      create: vi.fn(),
      reattach: vi.fn(async () => null),
    } as unknown as SandboxDriver;
    expect(await desktop(driver, "one", { action: "frame" })).toEqual({
      closed: true,
    });
    await expect(
      desktop(driver, "one", { action: "open", url: "http://127.0.0.1/" }),
    ).rejects.toThrow();
    expect(driver.create).not.toHaveBeenCalled();
  });
  const path = process.env.OSIRUS_CHROMIUM_PATH ?? "/usr/bin/chromium";
  it.skipIf(!existsSync(path))(
    "renders a page, allows manual input only after takeover and excludes subsequent bot reads",
    async () => {
      const dir = await mkdtemp(resolve(".desk-"));
      const socketPath = dir + "/desktop.sock";
      const call = (data: Record<string, unknown>) =>
        new Promise<{ status?: number; data: Record<string, unknown> }>(
          (done, fail) => {
            const req = request({ socketPath, method: "POST" }, (res) => {
              let value = "";
              res.on("data", (chunk) => (value += chunk));
              res.on("end", () =>
                done({
                  status: res.statusCode,
                  data: value ? JSON.parse(value) : {},
                }),
              );
            });
            req.on("error", fail);
            req.end(JSON.stringify(data));
          },
        );
      await writeFile(
        dir + "/desktop.mjs",
        DESKTOP_SCRIPT.replace(
          "async function act(input)",
          `await context.route("https://example.org/**",r=>r.fulfill({contentType:"text/html",body:'<body style="margin:0">Testseite<input autofocus oninput="document.title=this.value"></body>'}));
async function act(input)`,
        ).replace("url:page.url()", "title:await page.title(),url:page.url()"),
      );
      const child = spawn(process.execPath, ["desktop.mjs"], {
        cwd: dir,
        env: {
          NODE_ENV: "test",
          PATH: process.env.PATH,
          OSIRUS_CHROMIUM_PATH: path,
        },
        stdio: "inherit",
      });
      try {
        for (
          let i = 0;
          i < 150 && !existsSync(socketPath) && child.exitCode === null;
          i++
        )
          await delay(100);
        const browse = { action: "bot", url: "https://example.org/" };
        expect((await call(browse)).data.text).toContain("Testseite");
        expect((await call({ action: "text", text: "no" })).status).toBe(422);
        const take = await call({ action: "takeover", confirm: true });
        expect(take.data.manual).toBe(true);
        expect(take.data.image).toMatch(/^\/9j/);
        expect((await call({ action: "click", x: 100, y: 10 })).status).toBe(
          200,
        );
        expect((await call({ action: "text", text: "Hallo" })).data.title).toBe(
          "Hallo",
        );
        expect((await call(browse)).data).toEqual({ locked: true });
      } finally {
        if (child.exitCode === null) {
          const exit = new Promise((resolve) => child.once("exit", resolve));
          child.kill();
          const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
          await exit;
          clearTimeout(timer);
        }
        await rm(dir, { recursive: true, force: true });
      }
    },
    30000,
  );
});
