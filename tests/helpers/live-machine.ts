import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { symlink } from "node:fs/promises";
import {
  createServer,
  type IncomingHttpHeaders,
  type OutgoingHttpHeaders,
} from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { LocalWorkspaceDriver } from "../../src/lib/sandbox/local";
import type {
  SandboxDriver,
  SandboxHandle,
} from "../../src/lib/sandbox/driver";

// The cloud computer of Osirus Live on this computer, with a real browser.
// Only the edge of the world is replaced: every host name leads to a small
// server of the test, "intern.*" to a private address.

/** A browser on this computer. Without one, the tests that need it are skipped. */
export const BROWSER =
  [
    process.env.OSIRUS_CHROMIUM_PATH,
    "/usr/bin/chromium",
    "/opt/pw-browsers/chromium",
    "/usr/bin/google-chrome",
  ].find((path) => path && existsSync(path)) ?? null;

/**
 * The first start of a browser on a computer reads all of it from the disk,
 * which took over 16 seconds on a busy build machine; every later one takes
 * one to four. A cloud computer is given 16 seconds, so the first start here
 * happens before the tests that measure themselves against that.
 */
export async function wakeBrowser() {
  if (!BROWSER) return;
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({
    executablePath: BROWSER,
    args: ["--no-sandbox"],
    timeout: 110_000,
  });
  await (await browser.newPage()).goto("about:blank");
  await browser.close();
}

export type Visit = {
  method: string;
  host: string;
  path: string;
  body: string;
  headers: IncomingHttpHeaders;
};
export type Answer =
  | string
  | { status?: number; headers?: OutgoingHttpHeaders; body?: string | Buffer }
  | null
  | undefined;

export async function openSites(
  answer: (visit: Visit) => Answer | Promise<Answer>,
) {
  const visits: Visit[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (part) => (body += part));
    request.on("end", async () => {
      const visit = {
        method: request.method ?? "",
        host: request.headers.host ?? "",
        path: request.url ?? "",
        body,
        headers: request.headers,
      };
      visits.push(visit);
      const found = await answer(visit);
      const page =
        typeof found === "string"
          ? { body: found }
          : (found ?? { status: 404, body: "Nicht gefunden" });
      response.writeHead(page.status ?? 200, {
        "content-type": "text/html; charset=utf-8",
        ...page.headers,
      });
      response.end(page.body);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    port: (server.address() as AddressInfo).port,
    visits,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

function towards(port: number, script: string) {
  const parts: [string, string][] = [
    [
      "const find=(host)=>lookup(host,{family:4});",
      'const find=async(host)=>({address:host.startsWith("intern.")?"10.0.0.7":"93.184.216.34"});',
    ],
    [
      'const dial=(url,options,done)=>(url.protocol==="https:"?https:http).request(url,options,done);',
      `const dial=(url,options,done)=>http.request({host:"127.0.0.1",port:${port},path:url.pathname+url.search,method:options.method,headers:{...options.headers,host:url.host},agent:options.agent?agents["http:"]:false,signal:options.signal},done);`,
    ],
  ];
  for (const [from, to] of parts) {
    if (!script.includes(from)) throw new Error("the program has changed");
    script = script.replace(from, () => to);
  }
  return script;
}

export class LiveMachines implements SandboxDriver {
  readonly id = "local-live";
  private readonly local = new LocalWorkspaceDriver();
  private readonly programs = new Map<string, ChildProcess>();
  /** What reached a machine, in order. */
  readonly created: string[] = [];
  readonly removed: string[] = [];

  constructor(private readonly port: number) {}

  availability() {
    return this.local.availability();
  }

  private async dress(name: string, plain: SandboxHandle) {
    const root = (await plain.runCommand({ cmd: "pwd" })).stdout.trim();
    const handle: SandboxHandle = {
      sandboxId: plain.sandboxId,
      writeFiles: (files) =>
        plain.writeFiles(
          files.map((file) =>
            file.path.endsWith(".mjs")
              ? { ...file, content: towards(this.port, String(file.content)) }
              : file,
          ),
        ),
      readFile: (path) => plain.readFile(path),
      listFiles: (path) => plain.listFiles(path),
      previewUrl: () => null,
      stop: async () => {
        await this.remove(name);
      },
      runCommand: async (input) => {
        if (input.cmd !== "npm") return plain.runCommand(input);
        await symlink(resolve("node_modules"), join(root, "node_modules"));
        return {
          command: "npm",
          exitCode: 0,
          stdout: "",
          stderr: "",
          durationMs: 0,
        };
      },
      startBackground: async (input) => {
        this.programs.set(
          name,
          spawn(input.cmd, input.args ?? [], {
            cwd: root,
            env: {
              NODE_ENV: "test",
              PATH: process.env.PATH,
              HOME: root,
              TMPDIR: root,
              OSIRUS_CHROMIUM_PATH: BROWSER ?? "",
              ...input.env,
            },
            stdio: [
              "ignore",
              "ignore",
              process.env.OSIRUS_LIVE_DEBUG ? "inherit" : "ignore",
            ],
          }),
        );
      },
    };
    return handle;
  }

  async create(input: { name?: string } = {}) {
    const name = input.name ?? "live";
    this.created.push(name);
    return this.dress(
      name,
      await this.local.create({ name, persistent: true }),
    );
  }

  async reattach(name: string) {
    const plain = await this.local.reattach(name);
    return plain && this.programs.has(name) ? this.dress(name, plain) : null;
  }

  async remove(name: string) {
    this.removed.push(name);
    const child = this.programs.get(name);
    this.programs.delete(name);
    if (child && child.exitCode === null) {
      const gone = new Promise((done) => child.once("exit", done));
      child.kill();
      const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
      await gone;
      clearTimeout(timer);
    }
    await (await this.local.reattach(name))?.destroy?.();
    return true;
  }

  async close() {
    for (const name of [...this.programs.keys()]) await this.remove(name);
  }
}
