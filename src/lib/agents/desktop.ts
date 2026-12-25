import "server-only";
import { z } from "zod";
import { BROWSER_PACKAGES } from "../computer/browser";
import type { SandboxDriver, SandboxHandle } from "../sandbox/driver";
import { assertPublicUrl } from "../research/fetch";
import { computerName } from "./bot-computer-plan";
import { DESKTOP_SCRIPT } from "./desktop-script";

export const desktopSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("open"), url: z.string().url().max(2048) }),
  z.object({ action: z.literal("frame") }),
  z.object({ action: z.literal("takeover"), confirm: z.literal(true) }),
  z.object({ action: z.literal("stop") }),
  z.object({
    action: z.literal("click"),
    x: z.number().int().min(0).max(1023),
    y: z.number().int().min(0).max(639),
  }),
  z.object({ action: z.literal("text"), text: z.string().min(1).max(1000) }),
  z.object({
    action: z.literal("key"),
    key: z.enum([
      "Enter",
      "Tab",
      "Escape",
      "Backspace",
      "ArrowDown",
      "ArrowUp",
      "ArrowLeft",
      "ArrowRight",
    ]),
  }),
  z.object({
    action: z.literal("scroll"),
    delta: z.number().int().min(-640).max(640),
  }),
  z.object({ action: z.literal("back") }),
]);
type Input = z.infer<typeof desktopSchema> | { action: "bot"; url: string };
const frame = z.object({
  image: z
    .string()
    .max(2000000)
    .regex(/^[A-Za-z0-9+/=]+$/),
  url: z.string(),
  manual: z.boolean(),
});
const observation = z.union([
  z.object({ locked: z.literal(true) }),
  z.object({ text: z.string().max(6000) }),
]);
export function desktopName(
  userId: string,
  workspaceId: string,
  botId: string,
) {
  return computerName(userId + ":" + workspaceId, botId) + "-web";
}
/** What runs on the machine. The bots' browser, unless another is given. */
export type DesktopProgram = {
  script: string;
  env?: Record<string, string>;
};
export async function startDesktop(
  machine: SandboxHandle,
  signal?: AbortSignal,
  program: DesktopProgram = { script: DESKTOP_SCRIPT },
) {
  if (!machine.startBackground) throw Error("desktop_unavailable");
  await machine.writeFiles([
    { path: "package.json", content: '{"private":true,"type":"module"}' },
    { path: "desktop.mjs", content: program.script },
  ]);
  const result = await machine.runCommand({
    cmd: "npm",
    args: [
      "install",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      ...BROWSER_PACKAGES,
    ],
    timeoutMs: 80000,
    signal,
  });
  if (result.exitCode !== 0) throw Error("desktop_install");
  await machine.startBackground({
    cmd: "node",
    args: ["desktop.mjs"],
    ...(program.env ? { env: program.env } : {}),
  });
  const ready = await machine.runCommand({
    cmd: "sh",
    args: [
      "-c",
      "for i in $(seq 1 80); do test -S desktop.sock && exit 0; sleep 0.2; done; exit 1",
    ],
    timeoutMs: 18000,
    signal,
  });
  if (ready.exitCode !== 0) throw Error("desktop_start");
}
/** One command to the program on the machine, and its answer. */
export async function callDesktop(
  machine: SandboxHandle,
  input: object,
  signal?: AbortSignal,
): Promise<unknown> {
  // Keep typed input out of process arguments. No automatic replay on timeout.
  const output = await machine.runCommand({
    cmd: "sh",
    args: [
      "-c",
      'printf %s "$ACTION" | curl -fsS --max-time 25 --unix-socket desktop.sock --data-binary @- http://localhost/',
    ],
    env: { ACTION: JSON.stringify(input) },
    timeoutMs: 28000,
    signal,
  });
  if (output.exitCode !== 0) throw Error("desktop_busy");
  return JSON.parse(output.stdout);
}
export async function desktop(
  driver: SandboxDriver,
  name: string,
  input: Input,
  signal?: AbortSignal,
) {
  if (input.action === "stop") {
    if (!(await driver.remove?.(name))) throw Error("desktop_stop");
    return { stopped: true };
  }
  if ("url" in input) await assertPublicUrl(input.url);
  let machine = await driver.reattach?.(name);
  if (!machine) {
    if (!("url" in input)) return { closed: true };
    machine = await driver.create({
      name,
      internet: true,
      timeoutMs: 600000,
      signal,
    });
    try {
      await startDesktop(machine, signal);
    } catch (error) {
      await machine.stop().catch(() => undefined);
      throw error;
    }
  }
  const data = await callDesktop(machine, input, signal);
  return input.action === "bot" ? observation.parse(data) : frame.parse(data);
}
