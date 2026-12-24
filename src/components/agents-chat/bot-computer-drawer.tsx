"use client";

import {
  ArrowDown,
  Download,
  FileText,
  Loader2,
  Folder,
  Play,
  RefreshCw,
  Square,
  Terminal,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import Image from "next/image";
import { Desktop } from "./desktop";
import { ProjectPanel } from "./project-panel";
import { computerHonesty } from "@/lib/agents/computer-honesty";
import type { ComputerStepView, ComputerArtifactView } from "./sse";
import { cx } from "../ui/cx";

// A bot's cloud computer as Open Terminal shows it: a shell, the files in
// its working folder and the processes that run there. Everything goes
// through POST /api/agents/{id}/computer; the machine is never reached
// from the browser directly.

type Entry = { name: string; type: string; size?: number };
type Run = {
  id: string;
  command: string;
  status: string;
  exit_code: number | null;
  output?: Array<{ type: string; data: string }>;
};

type Tab = "desktop" | "projects" | "terminal" | "files" | "processes";

async function call<T>(botId: string, body: Record<string, unknown>) {
  const response = await fetch(`/api/agents/${botId}/computer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => null);
  const data = (await response?.json().catch(() => ({}))) as {
    ok?: boolean;
    result?: T;
    message?: string;
  };
  if (!response?.ok || !data?.ok || data.result === undefined)
    throw new Error(
      data?.message ??
        "Der Computer antwortet gerade nicht. Prüfe deine Verbindung.",
    );
  return data.result as T;
}

const text = (run: Run) =>
  (run.output ?? [])
    .map((chunk) => chunk.data)
    .join("")
    .replace(/\r\n/g, "\n");

export function BotComputerDrawer(props: {
  botId: string;
  botName: string;
  onClose: () => void;
  approved: boolean;
  grant: (allowed: boolean) => void;
  network?: "internet" | "registries";
  activity?: Activity;
  retry?: () => void;
}) {
  const [tab, setTab] = useState<Tab>("terminal");
  const inFlight = useRef(false);
  const retry = useRef<(() => Promise<void>) | null>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [command, setCommand] = useState("");
  const [history, setHistory] = useState<Run[]>([]);
  const [dir, setDir] = useState(".");
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [file, setFile] = useState<{
    path: string;
    content: string;
    image?: string;
  } | null>(null);
  const [processes, setProcesses] = useState<Run[] | null>(null);

  const guarded = useCallback(async (work: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    retry.current = work;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);

  const loadFiles = useCallback(
    (path: string) =>
      guarded(async () => {
        const result = await call<{ entries: Entry[] }>(props.botId, {
          action: "files",
          path,
        });
        setDir(path);
        setFile(null);
        setEntries(
          [...(result.entries ?? [])].sort(
            (a, b) =>
              Number(b.type === "directory") - Number(a.type === "directory") ||
              a.name.localeCompare(b.name),
          ),
        );
      }),
    [guarded, props.botId],
  );

  const loadProcesses = useCallback(
    () =>
      guarded(async () => {
        setProcesses(await call<Run[]>(props.botId, { action: "processes" }));
      }),
    [guarded, props.botId],
  );

  useEffect(() => {
    const element = drawer.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const run = (event: FormEvent) => {
    event.preventDefault();
    const line = command.trim();
    if (!line || busy) return;
    void guarded(async () => {
      const result = await call<Run>(props.botId, {
        action: "run",
        command: line,
      });
      setHistory((current) => [...current, result].slice(-30));
      setCommand((value) => (value.trim() === line ? "" : value));
      setEntries(null);
      setProcesses(null);
    });
  };

  const join = (name: string) =>
    dir === "." ? name : `${dir.replace(/\/$/, "")}/${name}`;

  return (
    <dialog
      className="bc-drawer"
      ref={drawer}
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
      aria-label={`Arbeitsbereich von ${props.botName}`}
    >
      <header className="bc-head">
        <Terminal size={16} aria-hidden="true" />
        <p className="bc-title">Arbeitsbereich · {props.botName}</p>
        <button
          type="button"
          className="bc-icon"
          onClick={props.onClose}
          aria-label="Schließen"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="bc-tabs" role="tablist" aria-label="Ansicht">
        {(
          [
            ["terminal", "Terminal"],
            ["files", "Dateien"],
            ["projects", "Projekte"],
            ...(props.network === "internet" ? [["desktop", "Browser"]] : []),
            ["processes", "Prozesse"],
          ] as Array<[Tab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            disabled={busy}
            aria-selected={tab === id}
            className={cx("bc-tab", tab === id && "bc-tab-active")}
            onClick={() => {
              setError(null);
              setTab(id);
              // Loaded on first view of the tab.
              if (id === "files" && entries === null) void loadFiles(".");
              if (id === "processes" && processes === null)
                void loadProcesses();
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="bc-note">{computerHonesty(props.network).summary}</p>
      {error ? (
        <p className="bc-error" role="alert">
          {error}
          <button
            type="button"
            className="bc-link"
            onClick={() => {
              if (retry.current) void guarded(retry.current);
            }}
          >
            Erneut versuchen
          </button>
        </p>
      ) : null}
      {busy ? (
        <p className="bc-note" role="status">
          Computer arbeitet…
        </p>
      ) : null}

      {tab === "desktop" ? (
        <Desktop
          id={props.botId}
          approved={props.approved}
          grant={props.grant}
        />
      ) : null}
      {tab === "projects" ? (
        <ProjectPanel
          id={props.botId}
          name={props.botName}
          reset={() => {
            setEntries(null);
            setHistory([]);
            setFile(null);
            setProcesses(null);
            setDir(".");
          }}
        />
      ) : null}
      {tab === "terminal" ? (
        <div className="bc-body">
          <div className="bc-history" aria-live="polite">
            {props.activity ? (
              <ComputerActivity activity={props.activity} retry={props.retry} />
            ) : null}
            {history.length === 0 ? (
              <p className="bc-note">Hier kannst du selbst Befehle eingeben.</p>
            ) : (
              history.map((item) => (
                <div key={item.id} className="bc-run">
                  <p className="bc-cmd">$ {item.command}</p>
                  <pre className="bc-out">{text(item) || " "}</pre>
                  <p className="bc-meta">
                    {item.status === "running"
                      ? "läuft weiter (siehe Prozesse)"
                      : `Exit ${item.exit_code ?? "–"}`}
                  </p>
                </div>
              ))
            )}
          </div>
          <form className="bc-prompt" onSubmit={run}>
            <span aria-hidden="true">$</span>
            <input
              value={command}
              disabled={busy}
              onChange={(event) => setCommand(event.target.value)}
              placeholder="z. B. pip install pandas && python3 skript.py"
              aria-label="Befehl"
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="submit"
              className="bc-icon"
              disabled={busy || !command.trim()}
              aria-label="Ausführen"
            >
              <Play size={16} aria-hidden="true" />
            </button>
          </form>
        </div>
      ) : null}

      {tab === "files" ? (
        <div className="bc-body">
          <div className="bc-row">
            <p className="bc-path">{dir === "." ? "work/" : `work/${dir}/`}</p>
            {dir !== "." ? (
              <button
                type="button"
                className="bc-link"
                onClick={() =>
                  void loadFiles(dir.split("/").slice(0, -1).join("/") || ".")
                }
              >
                Eine Ebene hoch
              </button>
            ) : null}
            <button
              type="button"
              className="bc-icon"
              onClick={() => void loadFiles(dir)}
              aria-label="Neu laden"
            >
              <RefreshCw size={14} aria-hidden="true" />
            </button>
          </div>
          {file ? (
            <div className="bc-file">
              <button
                type="button"
                className="bc-link"
                onClick={() => setFile(null)}
              >
                Zurück zur Liste
              </button>
              <p className="bc-cmd">{file.path}</p>
              {file.image ? (
                <Image
                  unoptimized
                  width={800}
                  height={600}
                  className="desk-photo"
                  src={file.image}
                  alt={file.path}
                />
              ) : (
                <pre className="bc-out">{file.content}</pre>
              )}
            </div>
          ) : (
            <ul className="bc-list">
              {(entries ?? [])
                .filter((entry) => entry.name !== ".osirus")
                .map((entry) => (
                  <li key={entry.name} className="bc-row">
                    <button
                      type="button"
                      className="bc-entry"
                      onClick={() =>
                        entry.type === "directory"
                          ? void loadFiles(join(entry.name))
                          : void guarded(async () => {
                              const ext = entry.name
                                .match(/\.(png|jpe?g|webp)$/i)?.[1]
                                ?.toLowerCase();
                              if (ext) {
                                const path = join(entry.name);
                                const response = await fetch(
                                  downloadPath(props.botId, path),
                                );
                                if (!response.ok)
                                  throw Error(
                                    "Bild konnte nicht geladen werden.",
                                  );
                                const image = await new Promise<string>(
                                  (resolve, reject) => {
                                    const reader = new FileReader();
                                    reader.onload = () =>
                                      resolve(String(reader.result));
                                    reader.onerror = () =>
                                      reject(
                                        Error("Keine Vorschau verfügbar."),
                                      );
                                    void response
                                      .blob()
                                      .then((blob) =>
                                        reader.readAsDataURL(
                                          blob.slice(
                                            0,
                                            blob.size,
                                            "image/" +
                                              (ext === "jpg" ? "jpeg" : ext),
                                          ),
                                        ),
                                      )
                                      .catch(reject);
                                  },
                                );
                                setFile({ path, content: "", image });
                                return;
                              }
                              const result = await call<{ content: string }>(
                                props.botId,
                                { action: "read", path: join(entry.name) },
                              );
                              setFile({
                                path: join(entry.name),
                                content: result.content ?? "",
                              });
                            })
                      }
                    >
                      {entry.type === "directory" ? (
                        <Folder size={14} aria-hidden="true" />
                      ) : (
                        <FileText size={14} aria-hidden="true" />
                      )}
                      {entry.name}
                    </button>
                    {entry.type !== "directory" ? (
                      <a
                        className="bc-icon"
                        download
                        href={downloadPath(props.botId, join(entry.name))}
                        aria-label={`${entry.name} herunterladen`}
                      >
                        <Download size={16} aria-hidden="true" />
                      </a>
                    ) : null}
                  </li>
                ))}
              {entries &&
              entries.filter((entry) => entry.name !== ".osirus").length ===
                0 ? (
                <li className="bc-note">Noch keine Dateien.</li>
              ) : null}
            </ul>
          )}
        </div>
      ) : null}

      {tab === "processes" ? (
        <div className="bc-body">
          <div className="bc-row">
            <p className="bc-path">Prozesse auf diesem Computer</p>
            <button
              type="button"
              className="bc-icon"
              onClick={() => void loadProcesses()}
              aria-label="Neu laden"
            >
              <RefreshCw size={14} aria-hidden="true" />
            </button>
          </div>
          <ul className="bc-list">
            {(processes ?? []).map((process) => (
              <li key={process.id} className="bc-process">
                <span className="bc-cmd">{process.command}</span>
                <span className="bc-meta">
                  {process.status === "running"
                    ? "läuft"
                    : `beendet (Exit ${process.exit_code ?? "–"})`}
                </span>
                {process.status === "running" ? (
                  <button
                    type="button"
                    className="bc-icon"
                    aria-label={`Prozess ${process.command} beenden`}
                    onClick={() =>
                      void guarded(async () => {
                        await call(props.botId, {
                          action: "kill",
                          id: process.id,
                        });
                        setProcesses(null);
                      })
                    }
                  >
                    <Square size={14} aria-hidden="true" />
                  </button>
                ) : null}
              </li>
            ))}
            {processes && processes.length === 0 ? (
              <li className="bc-note">
                Gerade läuft nichts. Befehle aus dem Chat und aus diesem
                Terminal bleiben hier stehen, auch wenn sie schon fertig sind.
              </li>
            ) : null}
          </ul>
        </div>
      ) : null}
    </dialog>
  );
}

const downloadPath = (id: string, path: string) =>
  `/api/agents/${id}/computer/file?path=${encodeURIComponent(path)}`;

export type Activity = {
  phase?: "open" | "running" | "finished" | "failed";
  runningCommand?: string;
  computer?: ComputerStepView[];
  computerFiles?: ComputerArtifactView[];
  streaming?: boolean;
  botId?: string | null;
};

export function ComputerActivity({
  activity,
  retry,
}: {
  activity: Activity;
  retry?: () => void;
}) {
  const steps = activity.computer ?? [];
  const unfinished = activity.phase === "running" || activity.phase === "open";
  const phase = unfinished && !activity.streaming ? "failed" : activity.phase;
  return (
    <>
      {steps.length || phase ? (
        <ComputerPanel
          steps={steps}
          phase={phase}
          command={phase === "running" ? activity.runningCommand : undefined}
          retry={retry}
        />
      ) : null}
      {activity.computerFiles?.length ? (
        <ComputerFilesPanel
          files={activity.computerFiles}
          botId={activity.botId}
        />
      ) : null}
    </>
  );
}

function ComputerFilesPanel(props: {
  files: Array<{ path: string; size: number | null }>;
  botId: string | null | undefined;
}) {
  return (
    <section className="ac-computer" aria-label="Geänderte Dateien">
      <p className="ac-computer-title">
        <FileText size={14} aria-hidden="true" /> Geänderte Dateien
        <span className="ac-computer-status">
          {props.files.length} {props.files.length === 1 ? "Datei" : "Dateien"}
        </span>
      </p>
      <ul className="ac-files">
        {props.files.map((file) => (
          <li key={file.path} className="ac-file">
            <FileText size={13} aria-hidden="true" className="ac-file-icon" />
            <span className="ac-file-path">{file.path}</span>
            {file.size !== null ? (
              <span className="ac-file-size">
                {file.size < 1024
                  ? `${file.size} B`
                  : `${(file.size / 1024).toFixed(1).replace(".", ",")} KB`}
              </span>
            ) : null}
            {props.botId ? (
              <a
                className="ac-file-download"
                aria-label={`${file.path} herunterladen`}
                href={downloadPath(props.botId, file.path)}
                download
                target="_blank"
                rel="noopener noreferrer"
              >
                <ArrowDown size={12} aria-hidden="true" /> Herunterladen
              </a>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The bot's own cloud computer: each command it ran, with its output. */
function ComputerPanel(props: {
  steps: ComputerStepView[];
  phase?: Activity["phase"];
  command?: string;
  retry?: () => void;
}) {
  const timedOut = props.steps.at(-1)?.exitCode === null;
  return (
    <section className="ac-computer" aria-label="Arbeitsbereich">
      <p className="ac-computer-title">
        <Terminal size={14} aria-hidden="true" /> Arbeitsbereich
        {props.phase ? (
          <span className="ac-computer-status" role="status">
            {props.phase === "open" || props.phase === "running" ? (
              <Loader2
                size={12}
                className="ac-computer-spin"
                aria-hidden="true"
              />
            ) : null}
            {
              {
                open: "startet …",
                running: "arbeitet …",
                failed: timedOut ? "Zeitlimit erreicht" : "Fehler",
                finished: "fertig",
              }[props.phase]
            }
          </span>
        ) : null}
      </p>
      {props.command ? <pre className="bc-out">$ {props.command}</pre> : null}
      {props.phase === "failed" ? (
        <p className="bc-error" role="alert">
          {timedOut
            ? "Der Befehl hat zu lange gedauert."
            : "Der Computer konnte den Auftrag nicht abschließen."}{" "}
          {props.retry ? (
            <button type="button" className="bc-link" onClick={props.retry}>
              Erneut versuchen
            </button>
          ) : null}
        </p>
      ) : null}
      {props.steps.map((step, index) => (
        <details
          key={index}
          className="ac-computer-step"
          open={index === props.steps.length - 1}
        >
          <summary>
            <code className="ac-computer-cmd">
              $ {step.command.split("\n")[0]}
              {step.command.includes("\n") ? " …" : ""}
            </code>
            <span
              className={cx(
                "ac-computer-exit",
                step.exitCode === 0 ? "ac-computer-ok" : "ac-computer-fail",
              )}
            >
              {step.exitCode === null
                ? "Zeitlimit erreicht"
                : step.exitCode === 0
                  ? "ok"
                  : `Exit ${step.exitCode}`}
            </span>
          </summary>
          {step.reason ? (
            <p className="ac-computer-reason">{step.reason}</p>
          ) : null}
          <pre className="ac-computer-out">
            {step.command.includes("\n") ? `$ ${step.command}\n\n` : ""}
            {step.output || "(keine Ausgabe)"}
          </pre>
        </details>
      ))}
    </section>
  );
}
