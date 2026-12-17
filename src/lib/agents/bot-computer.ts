import "server-only";
import { randomUUID } from "node:crypto";
import type { ProductIdentity } from "../auth/bootstrap";
import type { GatewayModel } from "../gateway/models";
import { failsWholeService } from "../gateway/routing";
import { completeBot } from "../gateway/bot-request";
import { estimateTokens, recordGatewayCall } from "../gateway/usage";
import { isSafeRelativePath } from "../sandbox/driver";
import type { SandboxDriver, SandboxHandle } from "../sandbox/driver";
import type { ComputerNetwork } from "./computer-network";
import { sandboxErrorSummary } from "../sandbox/error-summary";
import { redact } from "../security/redact";
import {
  COMPUTER_FILES_MAX_BYTES,
  type ComputerFiles,
} from "./bot-computer-files";
import {
  COMPUTER_ALLOWED_DOMAINS,
  COMPUTER_BUDGET_MS,
  COMPUTER_COMMAND_SECONDS,
  COMPUTER_MAX_STEPS,
  COMPUTER_MIN_STEP_MS,
  computerName,
  computerPlanMessages,
  parseComputerStep,
  stepCommand,
  type ComputerStep,
} from "./bot-computer-plan";

// Each bot has a named, temporary machine. Only its working folder persists.

const MACHINE_TIMEOUT_MS = 10 * 60 * 1000;
// Models asked per planning step, at most. A provider that is rate limited
// (or out of credit) is skipped for the rest of the step: production
// 2026-11-25, both candidates were free models of one provider, both rate
// limited, and the bot answered without its computer.
const PLAN_MODELS = 5;
/** Room for a whole program written with a heredoc in one command. */
const PLAN_MAX_TOKENS = 3_000;
/** One planning call, at most (writing a program takes a while). */
const PLAN_CALL_MS = 45_000;

export type ComputerPlanner = (
  steps: ComputerStep[],
  /** When the computer phase ends (epoch ms): no call may run past it. */
  context?: { deadline: number },
) => Promise<{
  command: string;
  reason: string;
} | null>;

/** Unusable plans in one step. The next model may answer; a third does not. */
const MAX_UNPARSABLE_PLANS = 2;

/** Planner backed by the bot's models; any failure means "no command". */
export function modelPlanner(input: {
  identity: ProductIdentity;
  sessionId: string;
  models: GatewayModel[];
  botName: string;
  message: string;
  signal?: AbortSignal;
  network?: ComputerNetwork;
}): ComputerPlanner {
  return async (steps, context) => {
    const messages = computerPlanMessages({
      botName: input.botName,
      message: input.message,
      steps,
      network: input.network,
    });
    const skipped = new Set<string>();
    let unparsable = 0;
    for (const model of input.models.slice(0, PLAN_MODELS)) {
      if (input.signal?.aborted) return null;
      if (skipped.has(model.provider)) continue;
      const left = context ? context.deadline - Date.now() : PLAN_CALL_MS;
      if (left < 3_000) return null;
      const limit = AbortSignal.timeout(Math.min(PLAN_CALL_MS, left));
      const started = Date.now();
      try {
        const result = await completeBot(input.identity.userId, {
          ref: model.ref,
          messages,
          maxTokens: PLAN_MAX_TOKENS,
          temperature: 0,
          signal: input.signal ? AbortSignal.any([input.signal, limit]) : limit,
        });
        const usage = {
          ...result.usage,
          inputTokens:
            result.usage.inputTokens ??
            estimateTokens(messages.map((entry) => entry.content).join("\n")),
          outputTokens:
            result.usage.outputTokens ?? estimateTokens(result.text),
        };
        const note = (status: "completed" | "failed", errorCode?: string) =>
          recordGatewayCall({
            identity: input.identity,
            model,
            surface: "ai",
            sessionId: input.sessionId,
            status,
            usage,
            latencyMs: Date.now() - started,
            errorCode,
          }).catch(() => undefined);
        const next = parseComputerStep(result.text);
        if (next) {
          await note("completed");
          logPlan(model.ref, "command");
          return next;
        }
        // A clear "no command" is a real answer. Prose or broken JSON is
        // not: it is recorded as failed, so it does not spend quota, and
        // the next model may try once. A second unusable reply ends the
        // step instead of asking every remaining model.
        if (declinesComputer(result.text)) {
          await note("completed");
          logPlan(model.ref, "declined");
          return null;
        }
        unparsable += 1;
        await note("failed", "invalid_json");
        logPlan(model.ref, "unparsable");
        if (unparsable >= MAX_UNPARSABLE_PLANS) return null;
        continue;
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        if (typeof code === "string" && failsWholeService(code, model.ref))
          skipped.add(model.provider);
        logPlan(model.ref, "error", code ?? "provider_error");
      }
    }
    return null;
  };
}

/** The planner said in its own format that no command is needed. */
export function declinesComputer(text: string) {
  return /"command"\s*:\s*null/.test(text);
}

/** Operator log: which model planned and how it answered (no content). */
function logPlan(model: string, outcome: string, code?: unknown) {
  console.info(
    JSON.stringify({
      event: "bot.computer.plan",
      model,
      outcome,
      ...(typeof code === "string" ? { code } : {}),
    }),
  );
}

/**
 * The bot's machine: the running one when there is one, else a fresh one
 * with the bot's working folder unpacked into it. Machines are not
 * persistent: Osirus keeps the folder itself (bot-computer-files.ts), not
 * a ~845 MB VM snapshot per bot.
 */
export async function openComputer(
  driver: SandboxDriver,
  name: string,
  signal?: AbortSignal,
  files?: ComputerFiles,
  /**
   * The network the bot works with (computer-network.ts). Absent: a new
   * machine gets the package registries, an existing one keeps its network
   * (the file and process views never change it).
   */
  network?: ComputerNetwork,
): Promise<SandboxHandle> {
  const found = driver.reattach
    ? await driver.reattach(name).catch(() => null)
    : null;
  // A machine deleted a moment ago (the end of a chat answer) can still be
  // found under its name; the probe tells, and a fresh one takes its place.
  const existing =
    found &&
    (await found.readFile(RESTORED_MARK).then(
      () => true,
      (error: unknown) => !machineGone(error),
    ))
      ? found
      : null;
  const machine =
    existing ??
    (await driver.create({
      name,
      timeoutMs: MACHINE_TIMEOUT_MS,
      allowedDomains: COMPUTER_ALLOWED_DOMAINS,
      internet: network === "internet",
      signal,
    }));
  // A machine made before the plan changed: its network follows the plan.
  if (existing && network && existing.setNetwork)
    await existing.setNetwork(
      network === "internet"
        ? { internet: true }
        : { allow: COMPUTER_ALLOWED_DOMAINS },
    );
  if (files) await restoreFolder(machine, files, signal);
  return machine;
}

const RESTORED_MARK = ".osirus/restored";

/** The sandbox no longer exists (deleted or expired). */
export function machineGone(error: unknown) {
  const summary = sandboxErrorSummary(error);
  return (
    summary.status === 404 ||
    summary.code === "not_found" ||
    /sandbox not found/i.test(summary.message ?? "")
  );
}
const ARCHIVE_IN = ".osirus/restore.b64";

/** Unpack the kept folder into a machine that does not have it yet. */
export async function restoreFolder(
  machine: SandboxHandle,
  files: ComputerFiles,
  signal?: AbortSignal,
) {
  if (await machine.readFile(RESTORED_MARK)) return;
  // A read error must not turn a saved workspace into an empty one.
  const archive = await files.load();
  if (archive) {
    await machine.writeFiles([{ path: ARCHIVE_IN, content: archive }]);
    const restored = await machine.runCommand({
      cmd: "bash",
      args: [
        "-c",
        `set -eo pipefail; trap 'rm -f ${ARCHIVE_IN}' EXIT; mkdir -p work; base64 -d ${ARCHIVE_IN} | tar xzf - -C work`,
      ],
      timeoutMs: 60_000,
      signal,
    });
    if (restored.exitCode !== 0) throw new Error("computer_restore_failed");
  }
  await machine.writeFiles([{ path: RESTORED_MARK, content: "1\n" }]);
}

/** Pack the working folder and keep it; false when it was not kept. */
export async function saveFolder(machine: SandboxHandle, files: ComputerFiles) {
  // A terminal action can finish while a chat is saving the same machine.
  // Keep the archives separate and avoid the command output length limit.
  const archive = `.osirus/${randomUUID()}.tgz`;
  const encoded = `${archive}.b64`;
  try {
    const packed = await machine.runCommand({
      cmd: "bash",
      args: [
        "-c",
        `set -e; mkdir -p work .osirus; tar czf ${archive} -C work .; size=$(stat -c %s ${archive}); echo "$size"; if [ "$size" -le ${COMPUTER_FILES_MAX_BYTES} ]; then base64 -w0 ${archive} > ${encoded}; fi`,
      ],
      timeoutMs: 60_000,
    });
    const size = Number(packed.stdout.trim());
    if (packed.exitCode !== 0 || !Number.isSafeInteger(size) || size <= 0)
      return false;
    if (size > COMPUTER_FILES_MAX_BYTES) {
      console.warn(
        JSON.stringify({
          event: "bot.computer.files",
          outcome: "too_large",
          size,
        }),
      );
      return false;
    }
    const content = await machine.readFile(encoded);
    if (!content || Buffer.byteLength(content, "base64") !== size) return false;
    return await files.save(content);
  } finally {
    await machine
      .runCommand({
        cmd: "rm",
        args: ["-f", archive, encoded],
        timeoutMs: 5_000,
      })
      .catch(() => undefined);
  }
}

/**
 * Run one step: the script goes in as a file, never into the shell line.
 * `seconds` cuts the command's own limit when the computer phase is nearly
 * over, so the machine stops it in time and its output still counts.
 */
export async function runStep(
  machine: SandboxHandle,
  command: string,
  signal?: AbortSignal,
  seconds = COMPUTER_COMMAND_SECONDS,
) {
  const line = stepCommand(seconds);
  await machine.writeFiles([{ path: line.file, content: `${command}\n` }]);
  const result = await machine.runCommand({
    cmd: line.cmd,
    args: line.args,
    timeoutMs: (line.seconds + 15) * 1000,
    signal,
  });
  // The command itself stays a file. The journal line is another file, so
  // the shell line that appends it never contains the command.
  await rememberRun(machine, {
    command,
    exitCode: result.exitCode,
  });
  // The output goes back to the model and onto the person's screen: a key
  // a command printed (an env dump, a config file) is removed first.
  return {
    exitCode: result.exitCode,
    output: redact(
      `${result.stdout}${result.stderr ? `\n${result.stderr}` : ""}`.trim(),
    ),
    durationMs: result.durationMs,
  };
}

/**
 * Append one finished command to the working folder. The folder is what
 * survives the machine going to sleep, so the Prozesse tab can still show
 * what the bot ran. Failures here do not fail the command.
 */
export async function rememberRun(
  machine: SandboxHandle,
  entry: { command: string; exitCode: number | null },
) {
  const command = entry.command.replace(/\s+/g, " ").trim().slice(0, 400);
  if (!command) return;
  const line = JSON.stringify({
    id: `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    command,
    status: "exited",
    exit_code: entry.exitCode,
  });
  try {
    await machine.writeFiles([
      { path: ".osirus/run-line.json", content: `${line}\n` },
    ]);
    await machine.runCommand({
      cmd: "bash",
      args: [
        "-c",
        "mkdir -p work/.osirus && cat .osirus/run-line.json >> work/.osirus/runs.jsonl && tail -n 40 work/.osirus/runs.jsonl > work/.osirus/runs.jsonl.tmp && mv work/.osirus/runs.jsonl.tmp work/.osirus/runs.jsonl && rm -f .osirus/run-line.json",
      ],
      timeoutMs: 10_000,
    });
  } catch {
    // The answer still stands when the journal cannot be written.
  }
}

/** A file the bot's computer produced during a run, shown as an artifact. */
export type ComputerArtifact = {
  /** Path relative to the working folder, e.g. "report.md" or "out/data.csv". */
  path: string;
  /** Bytes, when the listing carried it. */
  size: number | null;
};

export type ComputerRun = {
  steps: ComputerStep[];
  /**
   * Files the run created or changed in the working folder, listed from the
   * machine itself. Shown as downloadable artifacts under the answer, so a
   * bot that built files, folders or a program's outputs (Grok/OpenAI-style)
   * hands them to the person instead of only describing them.
   */
  files: ComputerArtifact[];
  /** Why the computer could not be used, when it could not. */
  error: string | null;
  /** Keep the folder before retiring the machine. False leaves it running. */
  release: () => Promise<boolean>;
};

/** Compare the same workspace before and after the commands. A failed
 * listing is unknown, never evidence that all the files are new. */
async function workFiles(machine: SandboxHandle) {
  const result = await machine
    .runCommand({
      cmd: "bash",
      args: [
        "-c",
        "mkdir -p work && cd work && find . -type d \\( -name .git -o -name .osirus -o -name node_modules -o -name .venv \\) -prune -o -type f -printf '%i\\t%C@\\t%s\\t%P\\0' | head -z -n 1001",
      ],
      timeoutMs: 10_000,
    })
    .catch(() => null);
  if (!result || result.exitCode !== 0) return null;
  const files = new Map<string, { signature: string; size: number }>();
  const entries = result.stdout.split("\0");
  if (entries.length > 1001 || entries.pop() !== "") return null;
  for (const entry of entries) {
    const [inode, time, size, path] = entry.split("\t");
    if (path && isSafeRelativePath(path))
      files.set(path, {
        signature: `${inode}:${time}:${size}`,
        size: Number(size),
      });
  }
  return files;
}

async function liveVisit(
  driver: SandboxDriver,
  userId: string,
  workspaceId: string,
  botId: string,
  url: string,
  seconds: number,
  signal?: AbortSignal,
) {
  const started = Date.now(),
    deadline = AbortSignal.timeout(seconds * 1000);
  const { desktop, desktopName } = await import("./desktop");
  const result = await desktop(
    driver,
    desktopName(userId, workspaceId, botId),
    { action: "bot", url },
    signal ? AbortSignal.any([signal, deadline]) : deadline,
  );
  return {
    exitCode: "text" in result ? 0 : 1,
    output:
      "text" in result
        ? redact(result.text)
        : "Der Browser wird gerade von dir gesteuert. Beende ihn für einen neuen Besuch.",
    durationMs: Date.now() - started,
  };
}

/** Read-only browser visits run in the bot's VM, under the turn deadline. */
async function browse(
  machine: SandboxHandle,
  raw: string,
  seconds: number,
  signal?: AbortSignal,
) {
  const started = Date.now();
  const limit = AbortSignal.timeout(seconds * 1000);
  const { assertPublicUrl } = await import("../research/fetch");
  const { SandboxBrowser } = await import("../computer/browser");
  const url = await assertPublicUrl(raw);
  const browser = new SandboxBrowser(machine, {
    signal: signal ? AbortSignal.any([signal, limit]) : limit,
  });
  const result = await browser.session({ url: url.href });
  const ok = !result.error && result.status !== null && result.status < 400;
  return {
    exitCode: ok ? 0 : 1,
    output: ok
      ? redact([result.title, result.visibleText].filter(Boolean).join("\n"))
      : "Der Browser konnte die Seite nicht öffnen.",
    durationMs: Date.now() - started,
  };
}

/**
 * Plan, run, look at the output, plan again, up to COMPUTER_MAX_STEPS. The
 * machine is only started once the planner asks for a first command.
 */
export async function runComputer(input: {
  driver: SandboxDriver;
  workspaceId: string;
  botId: string;
  plan: ComputerPlanner;
  onStep?: (step: ComputerStep) => void;
  desktopUserId?: string;
  onOpen?: () => void;
  onCommand?: (command: string) => void;
  signal?: AbortSignal;
  /** Where the bot's working folder is kept between uses. */
  files?: ComputerFiles;
  /** Less than COMPUTER_BUDGET_MS when the caller has less time left. */
  budgetMs?: number;
  /** The whole internet (paid plans, owners) or the package registries. */
  network?: ComputerNetwork;
}): Promise<ComputerRun> {
  const steps: ComputerStep[] = [];
  const files: ComputerArtifact[] = [];
  let machine: SandboxHandle | null = null;
  const release = async () => {
    if (!machine) return true;
    if (
      input.files &&
      !(await saveFolder(machine, input.files).catch(() => false))
    )
      return false;
    // A reattached terminal may keep its name and temporary files on stop.
    const current = machine;
    if (current.destroy)
      await current
        .destroy()
        .catch(() => current.stop().catch(() => undefined));
    else await current.stop().catch(() => undefined);
    return true;
  };
  const deadline =
    Date.now() + Math.min(COMPUTER_BUDGET_MS, input.budgetMs ?? Infinity);
  let before: Awaited<ReturnType<typeof workFiles>> = null;
  if (!input.driver.availability().configured)
    return { steps, files, error: "not_configured", release };
  try {
    while (
      steps.length < COMPUTER_MAX_STEPS &&
      deadline - Date.now() >= COMPUTER_MIN_STEP_MS
    ) {
      if (input.signal?.aborted) break;
      const next = await input.plan(steps, { deadline });
      if (!next) break;
      // A planner that asks for the same command a third time in a row is
      // stuck: its output will not change, so the run ends instead of
      // spending the remaining steps and quota on it.
      if (repeatsItself(steps, next.command)) {
        logPlan("loop", "repeated");
        break;
      }
      if (!machine) {
        input.onOpen?.();
        machine = await openComputer(
          input.driver,
          computerName(input.workspaceId, input.botId),
          input.signal,
          input.files,
          input.network ?? "registries",
        );
        before = await workFiles(machine);
      }
      // Planning (and starting the machine) may have used up the time: no
      // command starts that the machine could not finish before the deadline.
      const seconds = Math.floor((deadline - Date.now() - 5_000) / 1000);
      if (seconds < 3) break;
      const visit = next.command.match(/^browser\s+(https?:\/\/\S+)$/);
      if (visit && input.network !== "internet")
        throw new Error("browser_unavailable");
      input.onCommand?.(redact(next.command).slice(0, 2000));
      const ran = visit
        ? input.desktopUserId
          ? await liveVisit(
              input.driver,
              input.desktopUserId,
              input.workspaceId,
              input.botId,
              visit[1]!,
              Math.min(COMPUTER_COMMAND_SECONDS, seconds),
              input.signal,
            )
          : await browse(
              machine,
              visit[1]!,
              Math.min(COMPUTER_COMMAND_SECONDS, seconds),
              input.signal,
            )
        : await runStep(
            machine,
            next.command,
            input.signal,
            Math.min(COMPUTER_COMMAND_SECONDS, seconds),
          );
      const step: ComputerStep = {
        command: redact(next.command),
        reason: redact(next.reason),
        ...ran,
      };
      steps.push(step);
      input.onStep?.(step);
    }
    // List what the run built before the machine stops, so the answer can
    // carry the artifacts. The listing is the machine's own answer.
    if (machine && before && steps.length) {
      const after = await workFiles(machine);
      if (after)
        for (const [path, file] of after) {
          if (before.get(path)?.signature !== file.signature)
            files.push({ path, size: file.size });
          if (files.length === 100) break;
        }
    }
    return { steps, files, error: null, release };
  } catch (error) {
    if (input.signal?.aborted)
      return { steps, files, error: "cancelled", release };
    // The cause for the operator (credentials removed); a code for callers.
    console.error(
      "bot.computer failed",
      JSON.stringify(sandboxErrorSummary(error)),
    );
    return { steps, files, error: "computer_failed", release };
  }
}

/** Times the same command may run back to back before the run stops. */
export const COMPUTER_REPEAT_LIMIT = 2;

/** The command is the same as the last COMPUTER_REPEAT_LIMIT ones. */
export function repeatsItself(steps: ComputerStep[], command: string) {
  const same = (value: string) => value.replace(/\s+/g, " ").trim();
  const recent = steps.slice(-COMPUTER_REPEAT_LIMIT);
  return (
    recent.length === COMPUTER_REPEAT_LIMIT &&
    recent.every((step) => same(step.command) === same(command))
  );
}

/**
 * Delete bots' machines with their files and snapshots, when the bots or
 * the account go. Best effort and after the response: a machine that
 * cannot be reached now is gone within a week anyway (snapshot expiry).
 */
export async function deleteComputers(
  driver: SandboxDriver,
  workspaceId: string,
  botIds: string[],
  userId?: string,
) {
  if (!driver.availability().configured || !driver.reattach) return;
  for (const botId of botIds) {
    const machine = await driver
      .reattach(computerName(workspaceId, botId))
      .catch(() => null);
    await machine?.destroy?.().catch(() => undefined);
    if (userId) {
      const { desktopName } = await import("./desktop");
      await driver
        .remove?.(desktopName(userId, workspaceId, botId))
        .catch(() => false);
    }
  }
}
