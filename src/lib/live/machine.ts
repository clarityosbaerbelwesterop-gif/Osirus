import "server-only";
import { createHash } from "node:crypto";
import {
  callDesktop,
  startDesktop,
  type DesktopProgram,
} from "../agents/desktop";
import { FetchRefused, assertPublicUrl } from "../research/fetch";
import type { SandboxDriver, SandboxHandle } from "../sandbox/driver";
import { LIVE_SCRIPT } from "./machine-script";
import { reply, type Reply } from "./page";

/** Where an approved or chosen element was, so nothing else is clicked. */
export type Expect = {
  url: string;
  mark: string;
  spot: string;
  /** Only with an approval: the values that would go. */
  load?: string;
};

type Aim = { x: number; y: number; expect?: Expect };

export type Command =
  | { do: "look"; calm?: number }
  | { do: "inspect"; x: number; y: number }
  | { do: "open"; url: string }
  | ({ do: "click"; count?: number; field?: boolean } & Aim)
  | ({ do: "type"; text: string; replace: boolean; enter?: boolean } & Aim)
  | ({ do: "select"; option: string } & Aim)
  | { do: "text"; text: string }
  | { do: "key"; key: string; expect?: Expect }
  | { do: "scroll"; x: number; y: number; delta: number }
  | { do: "back" }
  | { do: "wait"; ms: number };

export type Manner = {
  by: "osirus" | "person";
  /** The number of the person's last word; an older order is not carried out. */
  word: number;
  /** The server has allowed what this action sets off. */
  allow?: boolean;
  /** Questions of the page to answer with yes: those the person has seen. */
  accept?: string[];
  /** The picture the caller already has. */
  known?: string;
};
export type Order = Command & Manner;

export type FrameSize = { width: number; height: number };

/** The machine is gone: its time was up, or it was removed. */
export class MachineGone extends Error {}
/** An address that is no public website. */
export class AddressRefused extends Error {}

/** One machine per session; the name follows from who and which. */
export function machineName(userId: string, sessionId: string) {
  return (
    "osirus-live-" +
    createHash("sha256")
      .update(userId + ":" + sessionId)
      .digest("hex")
      .slice(0, 24)
  );
}

const program = (size: FrameSize): DesktopProgram => ({
  script: LIVE_SCRIPT,
  env: {
    OSIRUS_LIVE_SIZE: JSON.stringify(size),
    // Without it the packaged browser's own system files are not unpacked.
    AWS_LAMBDA_JS_RUNTIME: "nodejs22.x",
  },
});

export async function startMachine(
  driver: SandboxDriver,
  name: string,
  options: {
    size: FrameSize;
    lifetimeMs: number;
    /** The machine is there; the browser follows. */
    onCreated?: () => void;
    signal?: AbortSignal;
  },
): Promise<SandboxHandle> {
  const machine = await driver.create({
    name,
    internet: true,
    timeoutMs: options.lifetimeMs,
    signal: options.signal,
  });
  options.onCreated?.();
  try {
    await startDesktop(machine, options.signal, program(options.size));
    return machine;
  } catch (error) {
    await (driver.remove?.(name) ?? machine.stop()).catch(() => undefined);
    throw error;
  }
}

export async function findMachine(driver: SandboxDriver, name: string) {
  const machine = await driver.reattach?.(name);
  if (!machine) throw new MachineGone("machine_gone");
  return machine;
}

export const removeMachine = async (driver: SandboxDriver, name: string) =>
  (await driver.remove?.(name)) ?? false;

export async function order(
  machine: SandboxHandle,
  input: Order,
  signal?: AbortSignal,
): Promise<Reply> {
  if (input.do === "open")
    await assertPublicUrl(input.url).catch((error: unknown) => {
      throw error instanceof FetchRefused
        ? new AddressRefused(error.message)
        : error;
    });
  return reply.parse(await callDesktop(machine, input, signal));
}
