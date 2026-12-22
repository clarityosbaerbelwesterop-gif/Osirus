import type { SandboxHandle } from "../sandbox/driver";
import { REPO_DIR } from "../coding/workspace";
import { ENGINE_UPSTREAM } from "./brand";
import { engineClient, EngineUnavailable } from "./client";
import {
  ENGINE_HOME,
  ENGINE_PORT,
  ENGINE_VERSION,
  engineEnvironment,
  type engineConfig,
} from "./config";

// The engine in a run's sandbox: installed once per workspace (the pinned
// release, from the package registry the sandbox may reach), started as a
// background process on its port and watched over HTTP. Its files live
// next to the repository, never in it, so they are never part of a diff
// or a pull request.

/** The engine's package for the sandbox's platform (Linux, x64). */
export const ENGINE_PACKAGE = `${ENGINE_UPSTREAM}-linux-x64`;

const INSTALL_TIMEOUT_MS = 240_000;
const READY_TIMEOUT_MS = 60_000;

/** Where the engine lives, from the repository's absolute path. */
export function enginePaths(root: string) {
  const base = root.replace(/\/[^/]+\/?$/, "") || "/";
  const home = `${base.replace(/\/+$/, "")}/${ENGINE_HOME}`;
  return {
    home,
    bin: `${home}/node_modules/${ENGINE_PACKAGE}/bin/${ENGINE_UPSTREAM}`,
    data: `${home}/home`,
  };
}

async function sandboxRoot(handle: SandboxHandle) {
  const result = await handle.runCommand({
    cmd: "pwd",
    cwd: REPO_DIR,
    timeoutMs: 15_000,
  });
  const root = result.stdout.trim();
  if (result.exitCode !== 0 || !root.startsWith("/"))
    throw new EngineUnavailable("repository_path_unknown");
  return root;
}

async function installedVersion(handle: SandboxHandle, bin: string) {
  const result = await handle
    .runCommand({ cmd: bin, args: ["--version"], timeoutMs: 30_000 })
    .catch(() => null);
  return result?.exitCode === 0 ? result.stdout.trim() : null;
}

export async function startEngine(input: {
  handle: SandboxHandle;
  password: string;
  restart: boolean;
  /** Only the engine that runs: throws when none answers. */
  attachOnly?: boolean;
  /** The configuration to start with; called only when a process starts. */
  config: () => ReturnType<typeof engineConfig>;
  /** Hosts the sandbox needs beyond its usual ones (the relay). */
  allowHosts: string[];
  /** The repository's absolute path, when an earlier slice found it. */
  root?: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}) {
  const { handle } = input;
  const sleep =
    input.sleep ??
    ((ms: number) => new Promise((done) => setTimeout(done, ms)));
  const baseUrl = handle.previewUrl(ENGINE_PORT);
  if (!baseUrl) throw new EngineUnavailable("port_not_exposed");
  const client = engineClient({
    baseUrl,
    password: input.password,
    fetchImpl: input.fetchImpl,
  });
  const root = input.root ?? (await sandboxRoot(handle));

  if (!input.restart) {
    const health = await client.health().catch(() => null);
    if (health?.healthy && health.version === ENGINE_VERSION)
      return { client, root, started: false };
  }
  if (input.attachOnly) throw new EngineUnavailable("not_running");

  if (handle.setNetwork && input.allowHosts.length) {
    const { WORKSPACE_ALLOWED_DOMAINS } = await import("../coding/session");
    await handle.setNetwork({
      allow: [...new Set([...WORKSPACE_ALLOWED_DOMAINS, ...input.allowHosts])],
    });
  }

  const paths = enginePaths(root);
  if ((await installedVersion(handle, paths.bin)) !== ENGINE_VERSION) {
    const install = await handle.runCommand({
      cmd: "npm",
      args: [
        "install",
        "--prefix",
        paths.home,
        "--no-save",
        "--no-audit",
        "--no-fund",
        "--ignore-scripts",
        "--loglevel=error",
        `${ENGINE_PACKAGE}@${ENGINE_VERSION}`,
      ],
      timeoutMs: INSTALL_TIMEOUT_MS,
    });
    if (install.exitCode !== 0)
      throw new EngineUnavailable(
        `install_failed_${install.exitCode ?? "timeout"}`,
      );
    if ((await installedVersion(handle, paths.bin)) !== ENGINE_VERSION)
      throw new EngineUnavailable("install_incomplete");
  }

  // One engine per workspace: an earlier process (another password, an old
  // grant, or one that stopped answering) is ended before the new one
  // takes the port.
  await endEngine(handle, paths.bin);

  if (!handle.startBackground)
    throw new EngineUnavailable("background_not_supported");
  await prepareEngineFolder(handle, paths.data);
  await handle.startBackground({
    cmd: paths.bin,
    args: ["serve", "--port", String(ENGINE_PORT), "--hostname", "0.0.0.0"],
    cwd: REPO_DIR,
    env: engineEnvironment({
      config: input.config(),
      password: input.password,
      home: paths.data,
    }),
  });

  const until = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < until) {
    const health = await client.health().catch(() => null);
    if (health?.healthy) return { client, root, started: true };
    await sleep(500);
  }
  throw new EngineUnavailable("not_ready");
}

/** The engine's own configuration folder, inside its data folder. */
export function engineConfigFolder(data: string) {
  return `${data.replace(/\/+$/, "")}/config/${ENGINE_UPSTREAM}`;
}

/**
 * What the configuration folder declares as installed: the helper package
 * the engine would otherwise install there, at the engine's own version.
 */
export function engineFolderManifest() {
  const dependencies = { [`@${ENGINE_UPSTREAM}-ai/plugin`]: ENGINE_VERSION };
  return {
    packageJson: JSON.stringify({ dependencies }),
    packageLock: JSON.stringify({
      lockfileVersion: 3,
      packages: { "": { dependencies } },
    }),
  };
}

/**
 * Writes the folder: $1 the folder, $2 package.json, $3 package-lock.json.
 * The .npmrc applies to that folder alone; the repository's npm settings
 * stay as they are.
 */
export const PREPARE_ENGINE_SCRIPT =
  'mkdir -p "$1/node_modules" && printf "%s\\n" "$2" > "$1/package.json" && printf "%s\\n" "$3" > "$1/package-lock.json" && printf "audit=false\\nfund=false\\n" > "$1/.npmrc"';

/**
 * On its first request the engine installs a helper package for
 * configuration plugins into its configuration folder, which Osirus never
 * uses, and checks every published version against the registry's security
 * advisories: about a minute at full CPU in which it answered nothing
 * (measured with 1.19.6). With the package declared as installed, it skips
 * that install. Should this fail, the engine still starts, only slower to
 * answer at first.
 */
async function prepareEngineFolder(handle: SandboxHandle, data: string) {
  const { packageJson, packageLock } = engineFolderManifest();
  await handle
    .runCommand({
      cmd: "sh",
      args: [
        "-c",
        PREPARE_ENGINE_SCRIPT,
        "sh",
        engineConfigFolder(data),
        packageJson,
        packageLock,
      ],
      timeoutMs: 15_000,
    })
    .catch(() => undefined);
}

/**
 * The pattern that finds the engine's process. Its first character sits in
 * brackets, so the pattern never matches the command that searches with it
 * (the pattern's own text is in that command's arguments): a plain pattern
 * ended the searching shell itself, before it could kill the engine.
 */
export function engineProcessPattern(bin: string) {
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return `[${bin.slice(0, 1)}]${escape(bin.slice(1))} serve`;
}

/** Asks the engine to end, then kills it if it is still there after 3 s. */
export const END_ENGINE_SCRIPT =
  'pkill -f "$1"; for i in 1 2 3 4 5 6; do pgrep -f "$1" >/dev/null || exit 0; sleep 0.5; done; pkill -9 -f "$1"; exit 0';

/**
 * End the engine's process: asked first, then killed. An engine that
 * stopped answering may not react to the request (seen locally).
 */
async function endEngine(handle: SandboxHandle, bin: string) {
  const pattern = engineProcessPattern(bin);
  await handle
    .runCommand({
      cmd: "sh",
      args: ["-c", END_ENGINE_SCRIPT, "sh", pattern],
      timeoutMs: 15_000,
    })
    .catch(() => undefined);
}

/** End the engine in this sandbox, if one runs. Never throws. */
export async function stopEngine(handle: SandboxHandle, root: string) {
  await endEngine(handle, enginePaths(root).bin);
}
