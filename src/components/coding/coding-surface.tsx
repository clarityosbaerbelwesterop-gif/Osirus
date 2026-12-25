"use client";

import type { Route } from "next";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  codingSlash,
  passesOnAcceptEdits,
  passesOnAutonomous,
  type CodingPermission,
} from "@/lib/coding/intent";
import {
  DEMO_LABEL,
  DEMO_REPOSITORY,
  DEMO_TASK,
} from "@/lib/coding/demo-project";
import {
  codingToolsNeeded,
  routeCodingEffort,
} from "@/lib/product/effort-router";
import { draftAfterSurfaceChange, type EffortId } from "@/lib/product/surfaces";
import type { RunSnapshot } from "@/lib/runtime/types";
import { chatRunPresentation, chatStatusLine } from "@/lib/ui/chat-status";
import { deriveRunView } from "@/lib/ui/run-view";
import { MessageList, type ChatMessage } from "../chat/message-list";
import { FreeQuotaPanel } from "../settings/plan-offer";
import { RunCard } from "../run-status/run-card";
import { CodeConsoleStarting } from "../run-status/code-console";
import { useShell } from "../shell/shell-context";
import { TopBar } from "../shell/top-bar";
import { Badge } from "../ui/badge";
import { EffortField } from "./effort-field";
import { PermissionSwitch } from "./permission-switch";
import {
  ArrowUp,
  Code2,
  FileText,
  GitBranch,
  Paperclip,
  ShieldCheck,
  Square,
  Wand2,
  X,
} from "lucide-react";
import { IMAGE_ACCEPT, normalizeImage } from "@/lib/attachments/client-image";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_LABEL } from "@/lib/attachments/limits";
import { ModelPicker } from "../agents-chat/model-picker";
import { useGatewayModels } from "../agents-chat/use-models";

type Repo = {
  owner: string;
  name: string;
  defaultBranch: string;
};

const TERMINAL = new Set(["completed", "failed", "cancelled"]);

/**
 * Coding is its own page: repository, branch, model and effort, then a run.
 * The picker lists the live catalog (GET /api/models/code), including Auto.
 * Bot cards and GET /api/models stay nameless. A run is marked started only
 * after the server accepts the connected grant.
 */
export function CodingSurface(props: {
  initialSessionId: string | null;
  initialMessages: ChatMessage[];
  initialRunId: string | null;
  /**
   * The session's finished run, shown (not polled) when the session is
   * opened again: someone who left an autonomous task comes back to its
   * result, its checks and its diff.
   */
  initialSnapshotRunId?: string | null;
  initialEffort: EffortId | null;
  initialEffortChosen?: boolean;
  initialPaused?: boolean;
  initialModel?: string | null;
  initialPermission?: CodingPermission;
  /** A task handed over (a chat answer, a bot): repository, branch and text. */
  handoff?: {
    repo: string | null;
    branch: string | null;
    task: string | null;
  } | null;
  /** Set by the work page when the free tier is on and its quota is empty. */
  freeQuotaEmpty?: boolean;
  /** When the spent free quota refills (ISO), if known. */
  freeQuotaAvailableAt?: string | null;
}) {
  const shell = useShell();
  const [sessionId, setSessionId] = useState(props.initialSessionId);
  const [messages, setMessages] = useState<ChatMessage[]>(
    props.initialMessages,
  );
  const [task, setTask] = useState(props.handoff?.task ?? "");
  // Photos and files for the task (a screenshot of a bug, a mock-up, a
  // spec): read at upload, sent with the start as attachmentIds.
  const [files, setFiles] = useState<
    Array<{ id: string; filename: string; ready: boolean; note: string | null }>
  >([]);
  const [uploading, setUploading] = useState(false);
  const picker = useRef<HTMLInputElement | null>(null);
  const attach = async (chosen: File) => {
    const file = await normalizeImage(chosen);
    if (file.size > MAX_UPLOAD_BYTES) {
      setStartFailure(`Die Datei ist größer als ${MAX_UPLOAD_LABEL}.`);
      return;
    }
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      if (sessionId) form.append("sessionId", sessionId);
      const response = await fetch("/api/attachments", {
        method: "POST",
        body: form,
      }).catch(() => null);
      const body = (await response?.json().catch(() => null)) as {
        attachment?: { id: string; filename: string; status: string };
      } | null;
      if (!response?.ok || !body?.attachment) {
        setStartFailure("Die Datei konnte nicht hochgeladen werden.");
        return;
      }
      const attachment = body.attachment;
      setFiles((current) =>
        [
          ...current,
          {
            id: attachment.id,
            filename: attachment.filename,
            ready: attachment.status === "parsed",
            note:
              attachment.status === "parsed"
                ? null
                : "Inhalt konnte nicht gelesen werden.",
          },
        ].slice(-8),
      );
    } finally {
      setUploading(false);
    }
  };
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [repoKey, setRepoKey] = useState("");
  const [branches, setBranches] = useState<string[] | null>(null);
  const [branch, setBranch] = useState("");
  const handoffRepo = props.handoff?.repo?.toLowerCase() ?? null;
  const handoffBranch = props.handoff?.branch ?? null;
  // Names come from the Code catalog only. Auto leaves the choice to the server.
  const {
    models: gatewayModels,
    featured: featuredModels,
    freeOnly,
    error: modelsError,
    selected: model,
    choose: chooseModel,
    reload: reloadModels,
  } = useGatewayModels("osirus.code.model", {
    endpoint: "/api/models/code",
    auto: true,
  });
  const [chosen, setChosen] = useState<EffortId | null>(
    props.initialEffortChosen ? props.initialEffort : null,
  );
  // What keeps Code from starting (repository, branch): blocks the start.
  const [failure, setFailure] = useState<string | null>(null);
  // What the GitHub repository list said (not connected, nothing shared, not
  // loadable). It blocks only a GitHub repository, never the demo project:
  // live 2026-12-02, the list answered "not connected" after the demo was
  // chosen and left "Starten" disabled for good.
  const [reposFailure, setReposFailure] = useState<string | null>(null);
  // The failure that says GitHub is not connected yet: while it shows, the
  // line links to Verbindungen.
  const [githubMissing, setGithubMissing] = useState<string | null>(null);
  // Why the last start did not go through: shown, never blocking. Live
  // 2026-11: a refused model pick sat in `failure` and Code could not start
  // again with any model until the page was reloaded.
  const [startFailure, setStartFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const setModel = (id: string) => {
    setStartFailure(null);
    setNotice(null);
    chooseModel(id);
  };
  const [paused, setPaused] = useState(Boolean(props.initialPaused));
  const [permission, setPermissionState] = useState<CodingPermission>(
    props.initialPermission ?? "ask",
  );
  const [running, setRunning] = useState(
    Boolean(props.initialRunId) && !props.initialPaused,
  );
  // While a run works (or is paused) the box is for a message to it, which
  // it reads before its next step, never for a second task. Only "Stopp"
  // ends the run (owner's review 2026-12-15: during a run the composer is
  // the message and Stopp, not disabled pickers).
  const [note, setNote] = useState("");
  const [sendingNote, setSendingNote] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [, setActiveEffort] = useState<EffortId | null>(
    props.initialRunId ? props.initialEffort : null,
  );
  const [snapshot, setSnapshot] = useState<RunSnapshot | null>(null);
  const [runId, setRunId] = useState(
    props.initialRunId ?? props.initialSnapshotRunId ?? null,
  );
  const threadKey = props.initialSessionId ?? "new";
  const [seenThread, setSeenThread] = useState(threadKey);
  if (seenThread !== threadKey) {
    setSeenThread(threadKey);
    setTask(draftAfterSurfaceChange("ai", "coding", task));
    setMessages(props.initialMessages);
    setSessionId(props.initialSessionId);
    setRunId(props.initialRunId ?? props.initialSnapshotRunId ?? null);
    setRunning(Boolean(props.initialRunId) && !props.initialPaused);
    setSnapshot(null);
    setFailure(null);
    setPaused(Boolean(props.initialPaused));
  }

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/connectors/github/repos", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          message?: string;
          repositories?: Repo[];
        };
        if (!response.ok || !body.ok || !body.repositories) {
          setRepos([]);
          const message =
            body.message ?? "Repositories konnten nicht geladen werden.";
          setGithubMissing(body.error === "not_connected" ? message : null);
          setReposFailure(message);
          return;
        }
        setRepos(body.repositories);
        setReposFailure(
          body.repositories.length === 0
            ? "Für diese Verbindung ist kein Repository freigegeben."
            : null,
        );
        const handed = handoffRepo
          ? body.repositories.find(
              (repo) =>
                `${repo.owner}/${repo.name}`.toLowerCase() === handoffRepo,
            )
          : null;
        if (handed) setRepoKey(`${handed.owner}/${handed.name}`);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setRepos([]);
        setReposFailure("Repositories konnten nicht geladen werden.");
      });
    return () => controller.abort();
  }, [handoffRepo]);

  useEffect(() => {
    // The demo project has one branch and no GitHub to ask.
    if (!repoKey || repoKey === DEMO_REPOSITORY) return;
    const [owner, name] = repoKey.split("/");
    if (!owner || !name) return;
    const controller = new AbortController();
    fetch(
      `/api/connectors/github/branches?owner=${encodeURIComponent(owner)}&name=${encodeURIComponent(name)}`,
      { cache: "no-store", signal: controller.signal },
    )
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          message?: string;
          branches?: string[];
        };
        if (!response.ok || !body.ok || !body.branches) {
          setBranches([]);
          setFailure(body.message ?? "Branches konnten nicht geladen werden.");
          return;
        }
        setBranches(body.branches);
        if (body.branches.length === 0) {
          setFailure(
            "Dieses Repository hat noch keinen Branch. Lege zuerst auf GitHub einen ersten Commit an, etwa mit einer README.",
          );
        } else {
          setFailure(null);
          if (handoffBranch && body.branches.includes(handoffBranch))
            setBranch(handoffBranch);
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setBranches([]);
        setFailure("Branches konnten nicht geladen werden.");
      });
    return () => controller.abort();
  }, [repoKey, handoffBranch]);

  const refresh = useCallback(async (id: string) => {
    const response = await fetch(`/api/runtime/${id}`, {
      cache: "no-store",
    }).catch(() => null);
    if (!response?.ok) return;
    const next = (await response.json()) as RunSnapshot;
    setSnapshot(next);
    const finished = TERMINAL.has(next.run.status);
    const nextPaused = Boolean(next.run.pausedAt) && !finished;
    setPaused(nextPaused);
    setRunning(!finished && !nextPaused);
    if (finished) {
      setActiveEffort(null);
      setCancelling(false);
    }
    setMessages(next.messages);
    setSessionId(next.run.sessionId);
  }, []);

  useEffect(() => {
    if (!runId || !running) return;
    const id = runId;
    const timer = window.setInterval(() => void refresh(id), 2000);
    return () => window.clearInterval(timer);
  }, [refresh, runId, running]);

  // A session opened again after its run finished shows that run once: its
  // status, checks and diff. Production 2026-12-07: an autonomous task
  // finished while its page was away, and on return the page showed no run
  // at all -- nothing said it was done.
  useEffect(() => {
    const id = props.initialRunId ? null : props.initialSnapshotRunId;
    if (!id) return;
    const timer = window.setTimeout(() => void refresh(id), 0);
    return () => window.clearTimeout(timer);
  }, [props.initialRunId, props.initialSnapshotRunId, refresh]);

  // Leaving the page no longer stops the run (owner's request 2026-12-06:
  // Code works on its own). It keeps running on the server and is in the
  // history; only "Stopp" ends it.

  const taskText = task.trim() || "Arbeite im gewählten Repository.";
  const suggestion = routeCodingEffort({
    chosen: null,
    task: taskText,
    toolsNeeded: codingToolsNeeded(taskText),
  }).effort;

  // Live 2026-11-13: one task started three times within 0.4 s (three
  // sessions, three runs), because `running` only flips once the server
  // answers. A ref blocks a second start synchronously.
  const startingRef = useRef(false);
  const [starting, setStarting] = useState(false);
  const start = async () => {
    if (running || paused || startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    try {
      await startOnce();
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  };

  const startOnce = async () => {
    const demo = repoKey === DEMO_REPOSITORY;
    const repo = demo
      ? null
      : repos?.find((item) => `${item.owner}/${item.name}` === repoKey);
    if (
      (!demo && !repo) ||
      !branch ||
      blocking ||
      !branches?.includes(branch)
    ) {
      if (!blocking)
        setStartFailure("Wähle zuerst ein Repository und einen Branch.");
      setRunning(false);
      setActiveEffort(null);
      return;
    }
    const requestId = crypto.randomUUID();
    const repository = repo
      ? `https://github.com/${repo.owner}/${repo.name}`
      : DEMO_REPOSITORY;
    const objective = [
      task.trim() || (demo ? DEMO_TASK : "Arbeite im gewählten Repository."),
      demo ? DEMO_LABEL : repository,
      branch,
    ].join("\n");
    setStartFailure(null);
    setNotice(null);
    const response = await fetch("/api/runtime", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        objective,
        requestId,
        sessionId,
        surface: "coding",
        mode: "coding",
        ...(files.some((file) => file.ready)
          ? {
              attachmentIds: files
                .filter((file) => file.ready)
                .map((file) => file.id),
            }
          : {}),
        coding: {
          repository,
          branch,
          effort: chosen,
          effortChosen: chosen !== null,
          permission,
          ...(model ? { model } : {}),
        },
      }),
    }).catch(() => null);
    if (!response?.ok) {
      const body = (await response?.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
      };
      setStartFailure(body.message ?? "Die Code-Aufgabe konnte nicht starten.");
      if (
        body.error === "model_unavailable" ||
        body.error === "model_not_in_plan"
      )
        reloadModels(model);
      setRunning(false);
      setActiveEffort(null);
      return;
    }
    const started = response.headers.get("X-Osirus-Run-Id");
    const startedSession = response.headers.get("X-Osirus-Session-Id");
    const replaced = response.headers.get("X-Osirus-Model-Fallback");
    if (replaced === "own_key")
      setNotice(
        "Dein Kontingent ist aufgebraucht. Osirus arbeitet mit deinem eigenen Schlüssel weiter.",
      );
    else if (replaced) {
      setNotice(
        "Das gewählte Modell war gerade nicht verfügbar. Osirus arbeitet mit einem verfügbaren Modell aus dem Katalog.",
      );
      reloadModels(model);
    }
    if (!started) {
      setStartFailure("Die Code-Aufgabe konnte nicht starten.");
      setRunning(false);
      setActiveEffort(null);
      return;
    }
    setPaused(false);
    setRunning(true);
    setActiveEffort(chosen ?? suggestion);
    setRunId(started);
    // The task now lives in the thread above; the field is free for the next.
    setTask("");
    setFiles([]);
    if (startedSession) {
      setSessionId(startedSession);
      shell.upsertSession({
        id: startedSession,
        title: repo ? `${repo.owner}/${repo.name}` : DEMO_LABEL,
        updatedAt: new Date().toISOString(),
        surface: "coding",
      });
      window.history.replaceState(
        null,
        "",
        `/app/coding?session=${startedSession}`,
      );
    }
    void response.body?.cancel().catch(() => undefined);
    void refresh(started);
  };

  const view = snapshot ? deriveRunView(snapshot) : null;
  const status = view ? chatRunPresentation(view.status) : null;
  // The demo project needs no GitHub: what the repository list said does not
  // stop it.
  const blocking =
    failure ?? (repoKey === DEMO_REPOSITORY ? null : reposFailure);
  const active = running || paused;
  const canStart = Boolean(
    repoKey &&
    branch &&
    branches?.includes(branch) &&
    !blocking &&
    !running &&
    !starting &&
    !paused,
  );

  const setPermission = async (next: CodingPermission) => {
    setPermissionState(next);
    if (!runId) return;
    await fetch(`/api/runtime/${runId}/intent`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: next }),
    }).catch(() => null);
    if (next === "ask") return;
    // What the new permission lets through is waiting right now: let it go.
    const passes =
      next === "autonomous" ? passesOnAutonomous : passesOnAcceptEdits;
    const waiting = view?.pendingApprovals.find((item) => passes(item.toolId));
    if (!waiting) return;
    await fetch(`/api/runtime/${runId}/approvals/${waiting.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "approved" }),
    }).catch(() => null);
    void refresh(runId);
  };

  const cancel = async () => {
    if (!runId || cancelling) return;
    setCancelling(true);
    const response = await fetch(`/api/runtime/${runId}/cancel`, {
      method: "POST",
    }).catch(() => null);
    if (!response?.ok) {
      setCancelling(false);
      setStartFailure(
        "Der Lauf konnte nicht gestoppt werden. Bitte noch einmal versuchen.",
      );
      return;
    }
    setStartFailure(null);
    setNotice(null);
    void refresh(runId);
  };

  const sendNote = async () => {
    const text = note.trim();
    if (!runId || !text || sendingNote) return;
    setSendingNote(true);
    const response = await fetch(`/api/runtime/${runId}/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    }).catch(() => null);
    setSendingNote(false);
    if (!response?.ok) {
      setStartFailure(
        response?.status === 409
          ? "Der Lauf ist schon beendet."
          : "Die Nachricht konnte nicht gesendet werden.",
      );
      return;
    }
    setNote("");
    setStartFailure(null);
    setNotice("Osirus liest deine Nachricht vor dem nächsten Schritt.");
    void refresh(runId);
  };

  const control = async (action: "pause" | "resume") => {
    if (!runId) return;
    if (action === "pause" && !running) return;
    if (action === "resume" && !paused) return;
    const response = await fetch(`/api/runtime/${runId}/pause`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action }),
    }).catch(() => null);
    if (!response?.ok) return;
    if (action === "pause") {
      setPaused(true);
      setRunning(false);
      return;
    }
    setPaused(false);
    setRunning(true);
    void refresh(runId);
  };

  return (
    <div className="chat-page">
      <div className="chat-column">
        <TopBar
          title="Code"
          status={
            paused ? (
              <Badge tone="warning">Pausiert</Badge>
            ) : status ? (
              <Badge tone={status.tone}>{status.label}</Badge>
            ) : null
          }
        />
        <div className="chat-scroll">
          <div className="chat-content">
            {props.freeQuotaEmpty ? (
              <FreeQuotaPanel
                availableAt={props.freeQuotaAvailableAt ?? null}
              />
            ) : null}
            {messages.length ? (
              <MessageList
                messages={messages}
                runObjective={view?.objective ?? null}
                streamingId={null}
                runSlot={
                  view ? (
                    <RunCard
                      view={view}
                      resumed
                      onRefresh={() => {
                        if (runId) void refresh(runId);
                      }}
                      onOpenWorkbench={null}
                    />
                  ) : null
                }
              />
            ) : (
              <div className="code-hero">
                <div className="code-hero-icon" aria-hidden="true">
                  <Code2 size={26} />
                </div>
                <h1 className="code-hero-title">Code</h1>
                <p className="code-hero-sub">
                  Repository und Branch wählen, Aufgabe beschreiben. Osirus
                  ändert den Code in einer Sandbox, führt die Tests aus und
                  zeigt dir den Diff, bevor etwas zurückgeschrieben wird.
                </p>
                <ol className="code-steps">
                  <li style={{ ["--d" as string]: "0ms" }}>
                    <GitBranch size={15} aria-hidden="true" /> Repository wählen
                  </li>
                  <li style={{ ["--d" as string]: "60ms" }}>
                    <Wand2 size={15} aria-hidden="true" /> Aufgabe beschreiben
                  </li>
                  <li style={{ ["--d" as string]: "120ms" }}>
                    <ShieldCheck size={15} aria-hidden="true" /> Diff prüfen
                  </li>
                </ol>
              </div>
            )}
            {running && !view ? <CodeConsoleStarting /> : null}
            {status ? (
              <p className="sr-only" role="status">
                {status.label}.{" "}
                {chatStatusLine(view?.status, view?.failure?.message)}
              </p>
            ) : null}
          </div>
        </div>
        <div className="code-dock">
          <form
            className="code-composer"
            onSubmit={(event) => {
              event.preventDefault();
              const slash = codingSlash(active ? note : task);
              if (slash) {
                if (slash === "pause") void control("pause");
                else if (slash === "resume") void control("resume");
                else if (slash === "accept-edits")
                  void setPermission("accept-edits");
                else if (slash === "autonomous")
                  void setPermission("autonomous");
                else if (slash === "ask") void setPermission("ask");
                else setFailure("Diesen Befehl gibt es nicht.");
                if (slash !== "unknown") setFailure(null);
                if (active) setNote("");
                else setTask("");
                return;
              }
              if (active) void sendNote();
              else void start();
            }}
          >
            {blocking || startFailure ? (
              <p className="composer-error" role="alert">
                {blocking ?? startFailure}
                {blocking && blocking === githubMissing ? (
                  <>
                    {" "}
                    <Link href={"/app/connections" as Route}>
                      GitHub verbinden
                    </Link>
                  </>
                ) : null}
              </p>
            ) : notice ? (
              <p className="composer-banner" role="status">
                {notice}
              </p>
            ) : null}
            {active ? null : (
              <div className="coding-picks">
                <label>
                  Repository
                  <select
                    aria-label="Repository"
                    value={repoKey}
                    onChange={(event) => {
                      const next = event.target.value;
                      if (next === DEMO_REPOSITORY) {
                        // Try Code without GitHub: one branch, a real task.
                        setFailure(null);
                        setBranches(["main"]);
                        setBranch("main");
                        setRepoKey(next);
                        if (!task.trim()) setTask(DEMO_TASK);
                        return;
                      }
                      setFailure(null);
                      setBranches(null);
                      setBranch("");
                      setRepoKey(next);
                    }}
                  >
                    <option value="">Repository wählen</option>
                    <option value={DEMO_REPOSITORY}>{DEMO_LABEL}</option>
                    {repos?.map((repo) => (
                      <option
                        key={`${repo.owner}/${repo.name}`}
                        value={`${repo.owner}/${repo.name}`}
                      >
                        {repo.owner}/{repo.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Branch
                  <select
                    aria-label="Branch"
                    value={branch}
                    disabled={!branches?.length}
                    onChange={(event) => {
                      setFailure(null);
                      setBranch(event.target.value);
                    }}
                  >
                    <option value="">Branch wählen</option>
                    {branches?.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="coding-model">
                  <span className="coding-model-label">Modell</span>
                  <ModelPicker
                    models={gatewayModels}
                    featured={featuredModels}
                    value={model}
                    onChange={setModel}
                    freeOnly={freeOnly}
                    error={modelsError}
                    allowAuto
                  />
                </div>
                <EffortField
                  chosen={chosen}
                  suggestion={task.trim() ? suggestion : null}
                  onChoose={setChosen}
                />
              </div>
            )}
            {!active && files.length ? (
              <ul className="composer-files" aria-label="Angehängte Dateien">
                {files.map((file) => (
                  <li
                    key={file.id}
                    className={file.ready ? "chip" : "chip chip-warn"}
                    title={file.note ?? file.filename}
                  >
                    <FileText size={13} aria-hidden="true" />
                    <span className="truncate">{file.filename}</span>
                    <button
                      type="button"
                      className="chip-remove"
                      aria-label={`${file.filename} entfernen`}
                      onClick={() => {
                        setFiles((current) =>
                          current.filter((item) => item.id !== file.id),
                        );
                        void fetch(`/api/attachments/${file.id}`, {
                          method: "DELETE",
                        }).catch(() => undefined);
                      }}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <label className="sr-only" htmlFor="coding-task">
              {active ? "Nachricht an Osirus" : "Aufgabe"}
            </label>
            <textarea
              id="coding-task"
              className="composer-input"
              value={active ? note : task}
              rows={active ? 1 : 2}
              maxLength={active ? 1000 : undefined}
              placeholder={
                active ? "Nachricht an Osirus …" : "Was soll sich ändern?"
              }
              onChange={(event) =>
                active
                  ? setNote(event.target.value)
                  : setTask(event.target.value)
              }
              onKeyDown={(event) => {
                // A message to a working run is one line: Enter sends it.
                if (
                  active &&
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
            />
            <div className="composer-bar">
              {active ? null : (
                <>
                  <input
                    ref={picker}
                    type="file"
                    className="sr-only"
                    tabIndex={-1}
                    aria-hidden="true"
                    accept={`${IMAGE_ACCEPT},.pdf,.txt,.md,.csv,.json,.ts,.tsx,.js,.jsx,.py,.go,.rs,.java,.sql,.yaml,.yml,.html,.css`}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      if (file) void attach(file);
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-label={
                      uploading
                        ? "Wird hochgeladen…"
                        : "Foto oder Datei anhängen"
                    }
                    title="Foto oder Datei anhängen"
                    disabled={uploading}
                    onClick={() => picker.current?.click()}
                  >
                    <Paperclip size={14} aria-hidden="true" />
                  </button>
                </>
              )}
              <PermissionSwitch
                value={permission}
                onChange={(next) => void setPermission(next)}
              />
              <div className="code-actions">
                {paused ? (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void control("resume")}
                  >
                    Fortsetzen
                  </button>
                ) : null}
                {active ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-quiet"
                      onClick={() => void cancel()}
                      disabled={cancelling}
                    >
                      <Square size={12} aria-hidden="true" />
                      {cancelling ? "Wird gestoppt…" : "Stopp"}
                    </button>
                    <button
                      type="submit"
                      className="btn btn-sm btn-primary"
                      aria-label="Nachricht senden"
                      title="Nachricht senden"
                      disabled={!note.trim() || sendingNote}
                    >
                      <ArrowUp size={14} aria-hidden="true" />
                    </button>
                  </>
                ) : (
                  <button
                    type="submit"
                    className="btn btn-sm btn-primary"
                    disabled={!canStart}
                    aria-busy={starting}
                  >
                    {starting ? "Startet…" : "Starten"}
                  </button>
                )}
              </div>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
