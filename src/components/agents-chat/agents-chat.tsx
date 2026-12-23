"use client";

import {
  ArrowDown,
  ArrowUp,
  Bot,
  Brain,
  CalendarClock,
  Check,
  ChevronRight,
  Code2,
  Copy,
  FileText,
  Globe,
  Loader2,
  Lightbulb,
  Pencil,
  Table2,
  Mic,
  Paperclip,
  Phone,
  RotateCcw,
  Sparkles,
  Square,
  Terminal,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { IMAGE_ACCEPT, normalizeImage } from "@/lib/attachments/client-image";
import { displayBotName } from "@/lib/agents/bot-name";
import { sessionHref } from "@/lib/product/surfaces";
import { BotOrb, type OrbState } from "../bots/bot-orb";
import dynamic from "next/dynamic";
import { useVoice } from "../bots/use-voice";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_LABEL } from "@/lib/attachments/limits";
import { Markdown } from "../chat/markdown";
import { useShell, type SessionSummary } from "../shell/shell-context";
import { notifyUsage } from "../motion/quota-bars";
import { OsirusMark } from "../shell/osirus-mark";
import { TopBar } from "../shell/top-bar";
import { cx } from "../ui/cx";
import type { Activity } from "./bot-computer-drawer";
import { ShareDialog } from "./share-dialog";
import {
  readChatStream,
  type ComputerStepView,
  type ToolBundleView,
  type ToolStepView,
} from "./sse";
import type { RememberedFact } from "@/lib/agents/memories";
import type { ToolDecisionInput } from "./tool-work";
import { CHAT_SUGGESTIONS } from "@/lib/product/sample-prompts";

const VoiceRoom = dynamic(() =>
  import("../bots/voice-room").then((m) => m.VoiceRoom),
);
const BotComputerDrawer = dynamic(() =>
  import("./bot-computer-drawer").then((m) => m.BotComputerDrawer),
);
const RoutinesDrawer = dynamic(() =>
  import("./routines-drawer").then((m) => m.RoutinesDrawer),
);
const ComputerActivity = dynamic(() =>
  import("./bot-computer-drawer").then((m) => m.ComputerActivity),
);
// Loaded once a bot works with tools: most chats never show either.
const RoomTools = dynamic(() =>
  import("./room-tools").then((m) => m.RoomTools),
);
const MemoryDrawer = dynamic(() =>
  import("./memory-drawer").then((m) => m.MemoryDrawer),
);
const RememberedFacts = dynamic(() =>
  import("./remembered-facts").then((m) => m.RememberedFacts),
);
const ToolSteps = dynamic(() => import("./tool-work").then((m) => m.ToolSteps));
const ToolBundleCard = dynamic(() =>
  import("./tool-work").then((m) => m.ToolBundleCard),
);

export type AgentsChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt?: string;
  reasoning?: string | null;
  botId?: string | null;
  partial?: boolean;
  /** Web sources the answer cites as [n]. */
  sources?: Array<{ n: number; title: string; url: string; domain: string }>;
  /** Files sent with a question. */
  attachments?: Array<{ id: string; filename: string }>;
  /** A bot asks to use one of the person's MCP tools. */
  toolRequest?: ToolRequestView;
  /** The reads a bot ran on its own for this answer. */
  toolSteps?: ToolStepView[];
  /** A bot's card: actions that wait for (or got) the person's approval. */
  toolBundle?: ToolBundleView;
  /** The bot wrote first: its routine, and the task the message answers. */
  routine?: { name: string; question: string };
  /** Commands the bot ran on its own cloud computer for this answer. */
  computer?: ComputerStepView[];
  /** Files the bot's computer produced, offered as downloadable artifacts. */
  computerFiles?: Array<{ path: string; size: number | null }>;
  /** What the bot just kept from the person's message. */
  remembered?: RememberedFact[];
  /**
   * Older clients kept the model name here. It is never rendered.
   * New payloads do not send it.
   */
  modelName?: string | null;
  /** Served from the answer cache: nothing was charged. */
  cached?: boolean;
};

export type ToolRequestView = {
  id: string;
  label: string;
  arguments: Record<string, unknown>;
  reason: string;
  status: "pending" | "running" | "done" | "failed" | "denied";
  error: string | null;
};

const TOOL_STATUS: Record<ToolRequestView["status"], string> = {
  pending: "Wartet auf deine Freigabe",
  running: "Läuft …",
  done: "Ausgeführt",
  failed: "Fehlgeschlagen",
  denied: "Abgelehnt",
};

/** The card a bot shows instead of text when it wants to use a tool. */
function ToolRequestCard(props: {
  request: ToolRequestView;
  disabled: boolean;
  onDecide: (approve: boolean) => void;
}) {
  const { request } = props;
  const args = JSON.stringify(request.arguments, null, 2);
  return (
    <section className="ac-tool-request" aria-label="Werkzeug-Anfrage">
      <p className="ac-tool-title">
        <Wrench size={14} aria-hidden="true" /> {request.label}
      </p>
      {request.reason ? (
        <p className="ac-tool-reason">{request.reason}</p>
      ) : null}
      {args !== "{}" ? <pre className="ac-tool-args">{args}</pre> : null}
      {request.status === "pending" ? (
        <div className="ac-tool-actions">
          <button
            type="button"
            className="ac-tool-approve"
            disabled={props.disabled}
            onClick={() => props.onDecide(true)}
          >
            Freigeben
          </button>
          <button
            type="button"
            className="ac-tool-deny"
            disabled={props.disabled}
            onClick={() => props.onDecide(false)}
          >
            Ablehnen
          </button>
        </div>
      ) : (
        <p
          className={cx("ac-tool-status", `ac-tool-${request.status}`)}
          role="status"
        >
          {TOOL_STATUS[request.status]}
          {request.status === "failed" && request.error
            ? `: ${request.error}`
            : ""}
        </p>
      )}
    </section>
  );
}

/** A file picked for the next message: uploading, ready, or refused. */
type PendingFile = {
  key: string;
  filename: string;
  id: string | null;
  state: "uploading" | "ready" | "error";
  note: string | null;
};

const MAX_FILE_BYTES = MAX_UPLOAD_BYTES;
/** The server's limit for one message (api/chat/stream). */
const MAX_MESSAGE_CHARS = 32_000;
const FILE_TYPES = `${IMAGE_ACCEPT},.pdf,.txt,.md,.markdown,.csv,.json,.log,.yaml,.yml,.xml,.html,.js,.jsx,.ts,.tsx,.py,.go,.rs,.java,.rb,.php,.c,.cpp,.h,.cs,.swift,.kt,.sql,.sh`;

function uploadError(status: number, code: string | undefined) {
  if (status === 413 || code === "too_large")
    return `Größer als ${MAX_UPLOAD_LABEL}.`;
  if (status === 415 || code === "unsupported_type")
    return "Dateityp wird nicht unterstützt.";
  if (status === 402) return "Speicher deines Plans ist voll.";
  if (status === 429) return "Zu viele Uploads. Kurz warten.";
  return "Upload fehlgeschlagen.";
}

type UiMessage = AgentsChatMessage & {
  streaming?: boolean;
  error?: string | null;
  thinkingStartedAt?: number | null;
  thinkingMs?: number | null;
  /** Reading the web before the answer starts. */
  searching?: boolean;
  phase?: Activity["phase"];
  runningCommand?: string;
  /** A calm note while the answer is fetched after a dropped connection. */
  notice?: string | null;
};

/**
 * Waits `ms`, or less: returns at once when the page comes back to the
 * front (Safari reopened), so a finished answer shows without delay.
 */
function pauseOrReturn(ms: number) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      resolve();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") done();
    };
    const timer = setTimeout(done, ms);
    document.addEventListener("visibilitychange", onVisible);
  });
}

/** A message that starts a turn: the person's, or a routine's own. */
const asksSomething = (message: AgentsChatMessage) =>
  message.role === "user" || Boolean(message.routine);
const questionOf = (message: AgentsChatMessage | undefined) =>
  message?.routine?.question ?? message?.content;

/** The saved answer to a turn in a thread, once the server has written it. */
export function savedAnswer(
  messages: AgentsChatMessage[],
  turn: { sent: string; regenerate: boolean; sentAt: number },
) {
  if (turn.regenerate)
    return (
      [...messages]
        .reverse()
        .find(
          (message) =>
            message.role === "assistant" &&
            Boolean(message.content) &&
            message.createdAt !== undefined &&
            Date.parse(message.createdAt) >= turn.sentAt - 2_000,
        ) ?? null
    );
  let user = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "user" && message.content === turn.sent) {
      user = index;
      break;
    }
  }
  if (user < 0) return null;
  return (
    messages
      .slice(user + 1)
      .find((message) => message.role === "assistant" && message.content) ??
    null
  );
}

export type AgentsBot = { id: string; name: string };

/** A bot's own room: the chat is locked to that bot. */
export type AgentsRoom = {
  bot: AgentsBot;
  network?: "internet" | "registries";
  role: string | null;
  conversations: { id: string; title: string; updatedAt: string }[];
  /** Notifications about messages of this bot that are now on the screen. */
  unread?: string[];
};

const ROOM_SUGGESTIONS = [
  {
    label: "Kennenlernen",
    prompt: "Stell dich kurz vor. Was kannst du für mich tun?",
  },
  { label: "Tag planen", prompt: "Hilf mir, meinen Tag zu planen" },
  {
    label: "Zusammenfassen",
    prompt: "Fass mir die wichtigsten Punkte zu einem Thema zusammen",
  },
];

type Thread = {
  sessionId: string;
  title: string;
  messages: AgentsChatMessage[];
};

const SUGGESTIONS = [
  { label: "Erklären", icon: Lightbulb, prompt: CHAT_SUGGESTIONS[0] },
  { label: "E-Mail schreiben", icon: Pencil, prompt: CHAT_SUGGESTIONS[1] },
  { label: "Vergleichen", icon: Table2, prompt: CHAT_SUGGESTIONS[2] },
  { label: "Code prüfen", icon: Code2, prompt: CHAT_SUGGESTIONS[3] },
];

const subscribeNever = () => () => undefined;
const localHour = () => new Date().getHours();
const serverHour = () => null;

function greeting(name: string | null, hour: number | null) {
  if (hour === null) return name ? `Hallo, ${name}` : "Hallo";
  const part =
    hour < 5
      ? "Gute Nacht"
      : hour < 11
        ? "Guten Morgen"
        : hour < 18
          ? "Guten Tag"
          : "Guten Abend";
  return name ? `${part}, ${name}` : part;
}

function seconds(ms: number) {
  return Math.max(1, Math.round(ms / 1000));
}

function errorText(
  status: number,
  body: { message?: string; error?: string } | null,
) {
  if (body?.message) return body.message;
  switch (body?.error) {
    case "rate_limited":
      return "Zu viele Nachrichten in kurzer Zeit. Bitte einen Moment warten.";
    case "unauthorized":
      return "Deine Sitzung ist abgelaufen. Bitte neu anmelden.";
    case "invalid_request":
      return "Die Nachricht konnte nicht gesendet werden.";
    default:
      return status >= 500
        ? "Osirus ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen."
        : "Die Nachricht konnte nicht gesendet werden.";
  }
}

const Thinking = memo(function Thinking(props: {
  text: string;
  live: boolean;
  startedAt: number | null;
  doneMs: number | null;
}) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!props.live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [props.live]);
  const elapsed = props.live
    ? props.startedAt
      ? now - props.startedAt
      : 0
    : (props.doneMs ?? 0);
  const label = props.live
    ? `Denkt nach${elapsed > 1500 ? ` · ${seconds(elapsed)} s` : ""}`
    : props.doneMs
      ? `Gedacht für ${seconds(props.doneMs)} s`
      : "Gedankengang";
  return (
    <div className={cx("ac-think", props.live && "ac-think-live")}>
      <button
        type="button"
        className="ac-think-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronRight
          size={14}
          aria-hidden="true"
          className={cx("ac-think-chevron", open && "ac-think-chevron-open")}
        />
        <span className={cx(props.live && "ac-shimmer")}>{label}</span>
      </button>
      {open ? <div className="ac-think-body">{props.text}</div> : null}
    </div>
  );
});

export const MessageView = memo(function MessageView(props: {
  message: UiMessage;
  botName: string | null;
  botSeed: string | null;
  isLast: boolean;
  busy: boolean;
  onRegenerate: () => void;
  onHandoff: (text: string) => void;
  onToolDecision: (messageId: string, approve: boolean) => void;
  onBundleDecision?: (
    messageId: string,
    decisions: ToolDecisionInput[],
  ) => void;
  onBundleUndo?: (messageId: string) => Promise<boolean>;
  onBundleHoldOver?: (messageId: string) => void;
}) {
  const { message } = props;
  const [copied, setCopied] = useState(false);
  if (message.role === "user") {
    return (
      <div className="ac-row ac-row-user">
        {message.attachments?.length ? (
          <ul className="ac-sent-files" aria-label="Angehängte Dateien">
            {message.attachments.map((file) => (
              <li key={file.id} className="ac-file">
                <FileText size={13} aria-hidden="true" />
                <span>{file.filename}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="ac-user">{message.content}</div>
      </div>
    );
  }
  const waiting =
    message.streaming &&
    !message.content &&
    !message.reasoning &&
    !message.toolSteps?.length &&
    !message.toolBundle;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="ac-row ac-row-assistant">
      <div className="ac-avatar" aria-hidden="true">
        {props.botSeed ? (
          <BotOrb
            seed={props.botSeed}
            size={24}
            state={
              message.streaming
                ? message.content
                  ? "speaking"
                  : "thinking"
                : "idle"
            }
          />
        ) : props.botName ? (
          <Bot size={16} />
        ) : (
          <OsirusMark />
        )}
      </div>
      <div className="ac-assistant">
        {props.botName ? (
          <p className="ac-bot-name">
            {props.botName}
            {message.routine ? (
              <span className="ac-routine"> · {message.routine.name}</span>
            ) : null}
          </p>
        ) : null}
        {/* What the bot looked up comes first: it happened before it thought. */}
        {message.toolSteps?.length && !message.toolBundle ? (
          <ToolSteps
            steps={message.toolSteps}
            live={Boolean(
              message.streaming && !message.content && !message.reasoning,
            )}
          />
        ) : null}
        {message.reasoning ? (
          <Thinking
            text={message.reasoning}
            live={Boolean(message.streaming && !message.content)}
            startedAt={message.thinkingStartedAt ?? null}
            doneMs={message.thinkingMs ?? null}
          />
        ) : null}
        {waiting ? (
          <div
            className="ac-waiting"
            role="status"
            aria-label={
              message.searching ? "Osirus sucht im Web" : "Osirus schreibt"
            }
          >
            <i />
            <i />
            <i />
            {message.searching ? (
              <span className="ac-searching">Sucht im Web …</span>
            ) : null}
          </div>
        ) : null}
        {message.phase ||
        message.computer?.length ||
        message.computerFiles?.length ? (
          <ComputerActivity activity={message} />
        ) : null}
        {/* Nobody asked here, so the bot says first what the card is about. */}
        {message.routine && message.toolBundle ? (
          <div className="ac-answer">
            <Markdown content={message.content} runnable />
          </div>
        ) : null}
        {message.toolBundle ? (
          <ToolBundleCard
            bundle={message.toolBundle}
            disabled={props.busy || message.id.startsWith("pending-")}
            onDecide={(decisions) =>
              props.onBundleDecision?.(message.id, decisions)
            }
            onUndo={async () =>
              (await props.onBundleUndo?.(message.id)) ?? false
            }
            onHoldOver={() => props.onBundleHoldOver?.(message.id)}
          />
        ) : message.toolRequest ? (
          <ToolRequestCard
            request={message.toolRequest}
            disabled={props.busy || message.id.startsWith("pending-")}
            onDecide={(approve) => props.onToolDecision(message.id, approve)}
          />
        ) : message.content ? (
          <div
            className={cx(
              "ac-answer",
              message.streaming && "ac-answer-streaming",
            )}
          >
            {/* Finished answers can run their code blocks in a sandbox. */}
            <Markdown content={message.content} runnable={!message.streaming} />
          </div>
        ) : null}
        {message.sources?.length ? (
          <section className="ac-sources" aria-label="Quellen">
            <p className="ac-sources-title">Quellen</p>
            <ol>
              {message.sources.map((source) => (
                <li key={source.n} value={source.n}>
                  <a
                    href={source.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <span className="ac-source-title">{source.title}</span>
                    <span className="ac-source-domain">{source.domain}</span>
                  </a>
                </li>
              ))}
            </ol>
          </section>
        ) : null}
        {message.remembered?.length && message.botId ? (
          <RememberedFacts botId={message.botId} facts={message.remembered} />
        ) : null}
        {message.notice ? (
          <p className="ac-notice" role="status">
            {message.notice}
          </p>
        ) : null}
        {message.error ? (
          <div className="ac-error" role="alert">
            <p>{message.error}</p>
            {props.isLast && !props.busy ? (
              <button
                type="button"
                className="ac-error-retry"
                onClick={props.onRegenerate}
              >
                <RotateCcw size={14} aria-hidden="true" /> Erneut versuchen
              </button>
            ) : null}
          </div>
        ) : null}
        {!message.streaming &&
        message.content &&
        !message.toolRequest &&
        !message.toolBundle ? (
          <div className="ac-actions">
            <button
              type="button"
              className="ac-action"
              onClick={() => void copy()}
              aria-label="Antwort kopieren"
            >
              {copied ? (
                <Check size={14} aria-hidden="true" />
              ) : (
                <Copy size={14} aria-hidden="true" />
              )}
              <span>{copied ? "Kopiert" : "Kopieren"}</span>
            </button>
            {props.isLast && !message.routine ? (
              <button
                type="button"
                className="ac-action"
                onClick={props.onRegenerate}
                disabled={props.busy}
              >
                <RotateCcw size={14} aria-hidden="true" />
                <span>Neu</span>
              </button>
            ) : null}
            {message.content.includes("```") ? (
              <button
                type="button"
                className="ac-action"
                onClick={() => props.onHandoff(message.content)}
                title="Als Aufgabe an Code übergeben: Code arbeitet sie in deinem Repository ab"
              >
                <Code2 size={14} aria-hidden="true" />
                <span>An Code</span>
              </button>
            ) : null}
            {message.partial ? (
              <span className="ac-model-tag">abgebrochen</span>
            ) : null}
            {message.cached ? (
              <span
                className="ac-answered-by"
                title="Aus dem Antwort-Cache: kein neuer Aufruf, zählt nicht gegen dein Kontingent"
              >
                aus dem Cache
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
});

export function AgentsChat(props: {
  initialThread: Thread | null;
  bots: AgentsBot[];
  greetingName: string | null;
  initialBotId?: string | null;
  initialPrompt?: string | null;
  /** Set on a bot's own page: the chat talks only to this bot. */
  room?: AgentsRoom | null;
}) {
  const { bindChat, upsertSession } = useShell();
  const room = props.room ?? null;
  const basePath = room ? `/app/agents/${room.bot.id}` : "/app";
  const router = useRouter();
  const [sessionId, setSessionId] = useState<string | null>(
    props.initialThread?.sessionId ?? null,
  );
  const [messages, setMessages] = useState<UiMessage[]>(
    props.initialThread?.messages ?? [],
  );
  const [title, setTitle] = useState<string | null>(
    props.initialThread?.title ?? null,
  );
  const [input, setInput] = useState(props.initialPrompt ?? "");
  const [internetFor, setInternetFor] = useState<string | null>(null);
  const [computerOpen, setComputerOpen] = useState(false);
  const [routinesOpen, setRoutinesOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [botId, setBotId] = useState<string | null>(
    room
      ? room.bot.id
      : props.bots.some((bot) => bot.id === props.initialBotId)
        ? (props.initialBotId ?? null)
        : null,
  );
  const [readAloud, setReadAloud] = useState(false);
  const readAloudRef = useRef(false);
  const sendRef = useRef<(text: string, spoken: boolean) => void>(
    () => undefined,
  );
  const search = useSearchParams();
  const [voiceOpen, setVoiceOpen] = useState(
    Boolean(room && search.get("voice") === "1"),
  );
  const [transcript, setTranscript] = useState("");
  const callOpen = useRef(voiceOpen);
  const callButton = useRef<HTMLButtonElement>(null);
  const voice = useVoice((text, final) => {
    if (callOpen.current) setTranscript(text);
    else setInput(text);
    if (final && text && (callOpen.current || readAloudRef.current))
      sendRef.current(text, callOpen.current);
  }, room?.bot.id);
  // What the bot wrote first is on the screen now: the dot and the badge go.
  const unread = room?.unread?.join(",");
  useEffect(() => {
    if (!unread) return;
    void fetch("/api/notifications", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ read: unread.split(",") }),
    })
      .then((response) => {
        if (response.ok) router.refresh();
      })
      .catch(() => undefined);
  }, [unread, router]);
  const toggleCall = () => {
    const next = !voiceOpen;
    voice.endCall();
    callOpen.current = next;
    setVoiceOpen(next);
    setTranscript("");
    const url = new URL(window.location.href);
    if (next) url.searchParams.set("voice", "1");
    else {
      url.searchParams.delete("voice");
      requestAnimationFrame(() => callButton.current?.focus());
    }
    window.history.replaceState(null, "", url);
  };
  const speak = voice.speak,
    hush = voice.hush;
  const [atBottom, setAtBottom] = useState(true);
  const [web, setWeb] = useState(false);
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const uploading = files.some((file) => file.state === "uploading");
  // The greeting follows the reader's clock, known only after hydration.
  const hour = useSyncExternalStore(subscribeNever, localHour, serverHour);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const stickRef = useRef(true);

  const botsById = useMemo(
    () => new Map(props.bots.map((bot) => [bot.id, bot])),
    [props.bots],
  );
  const activeBot = room
    ? room.bot
    : botId
      ? (botsById.get(botId) ?? null)
      : null;

  // Keep the newest text in view while it streams, unless the reader scrolled up.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || !stickRef.current) return;
    element.scrollTop = element.scrollHeight;
  }, [messages]);

  const onScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const near =
      element.scrollHeight - element.scrollTop - element.clientHeight < 96;
    stickRef.current = near;
    setAtBottom(near);
  };

  const scrollToBottom = () => {
    const element = scrollRef.current;
    if (!element) return;
    stickRef.current = true;
    element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
  };

  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "0px";
    element.style.height = `${Math.min(element.scrollHeight, 240)}px`;
  }, [input]);

  // The newest thread request wins. Without this, opening chat A and then
  // chat B could show A's messages under B when A's answer arrived last,
  // and "new chat" during a load filled the empty chat with the old thread.
  const openSeqRef = useRef(0);
  const openAbortRef = useRef<AbortController | null>(null);

  const resetThread = useCallback(() => {
    openSeqRef.current += 1;
    openAbortRef.current?.abort();
    abortRef.current?.abort();
    setSessionId(null);
    setMessages([]);
    setTitle(null);
    setInput("");
    setFiles([]);
    setBusy(false);
    window.history.replaceState(null, "", basePath);
    textareaRef.current?.focus();
  }, [basePath]);

  const openThread = useCallback(
    async (session: SessionSummary) => {
      const roomBot = room?.bot.id ?? null;
      // A bot's thread opens in that bot's room, a plain chat outside one.
      if (
        (session.surface === "bot" &&
          session.botId &&
          session.botId !== roomBot) ||
        (roomBot && session.surface !== "bot")
      ) {
        router.push(sessionHref(session) as Route);
        return;
      }
      if (
        session.surface &&
        session.surface !== "ai" &&
        session.surface !== "bot"
      ) {
        router.push(
          `${session.surface === "coding" ? "/app/coding" : "/app/agent"}?session=${session.id}` as Route,
        );
        return;
      }
      abortRef.current?.abort();
      setBusy(false);
      setFiles([]);
      setSessionId(session.id);
      setMessages([]);
      setTitle(session.title);
      window.history.replaceState(
        null,
        "",
        `${basePath}?session=${session.id}`,
      );
      const seq = (openSeqRef.current += 1);
      openAbortRef.current?.abort();
      const loading = new AbortController();
      openAbortRef.current = loading;
      const response = await fetch(`/api/chat/threads/${session.id}`, {
        cache: "no-store",
        signal: loading.signal,
      }).catch(() => null);
      // Another chat (or a new one) was opened meanwhile: this answer is old.
      if (seq !== openSeqRef.current) return;
      if (!response?.ok) {
        setMessages([
          {
            id: "missing",
            role: "assistant",
            content: "",
            error: "Dieser Chat konnte nicht geladen werden.",
          },
        ]);
        return;
      }
      const thread = (await response.json().catch(() => null)) as Thread | null;
      if (seq !== openSeqRef.current) return;
      if (!thread) {
        setMessages([
          {
            id: "missing",
            role: "assistant",
            content: "",
            error: "Dieser Chat konnte nicht geladen werden.",
          },
        ]);
        return;
      }
      stickRef.current = true;
      // A message sent while the thread was still loading stays below it.
      setMessages((current) => [
        ...thread.messages,
        ...current.filter(
          (message) =>
            message.id.startsWith("user-") || message.id.startsWith("pending-"),
        ),
      ]);
    },
    [basePath, room, router],
  );

  useEffect(() => {
    bindChat({
      activeSessionId: sessionId,
      running: busy,
      select: (session) => void openThread(session),
      newTask: resetThread,
    });
  }, [bindChat, busy, openThread, resetThread, sessionId]);

  useEffect(() => () => bindChat(null), [bindChat]);

  useEffect(() => {
    if (!props.initialThread && !callOpen.current) textareaRef.current?.focus();
  }, [props.initialThread]);

  const upload = useCallback(
    async (chosen: File[]) => {
      // Photos are made upload-sized first (a phone photo is 4–6 MB).
      const picked = await Promise.all(chosen.slice(0, 8).map(normalizeImage));
      const entries = picked.map((file, index) => ({
        file,
        key: `${Date.now()}-${index}-${file.name}`,
      }));
      setFiles((current) => [
        ...current,
        ...entries.map(({ file, key }) => ({
          key,
          filename: file.name,
          id: null,
          state:
            file.size > MAX_FILE_BYTES
              ? ("error" as const)
              : ("uploading" as const),
          note: file.size > MAX_FILE_BYTES ? uploadError(413, undefined) : null,
        })),
      ]);
      await Promise.all(
        entries
          .filter(({ file }) => file.size <= MAX_FILE_BYTES)
          .map(async ({ file, key }) => {
            const form = new FormData();
            form.append("file", file);
            if (sessionId) form.append("sessionId", sessionId);
            const response = await fetch("/api/attachments", {
              method: "POST",
              body: form,
            }).catch(() => null);
            const body = (await response?.json().catch(() => null)) as {
              attachment?: { id: string; status: string; note: string | null };
              error?: string;
            } | null;
            setFiles((current) =>
              current.map((entry) =>
                entry.key !== key
                  ? entry
                  : response?.ok && body?.attachment
                    ? {
                        ...entry,
                        id: body.attachment.id,
                        state:
                          body.attachment.status === "parsed"
                            ? "ready"
                            : "error",
                        note:
                          body.attachment.status === "parsed"
                            ? null
                            : "Inhalt konnte nicht gelesen werden.",
                      }
                    : {
                        ...entry,
                        state: "error",
                        note: uploadError(response?.status ?? 0, body?.error),
                      },
              ),
            );
          }),
      );
    },
    [sessionId],
  );

  const removeFile = (key: string) => {
    const entry = files.find((file) => file.key === key);
    setFiles((current) => current.filter((file) => file.key !== key));
    if (entry?.id)
      void fetch(`/api/attachments/${entry.id}`, { method: "DELETE" }).catch(
        () => undefined,
      );
  };

  const send = useCallback(
    async (
      text: string,
      options: {
        regenerate?: boolean;
        toolMessageId?: string;
        /** The last answer is written again. */
        again?: boolean;
        spoken?: boolean;
        retryComputer?: boolean;
        picture?: string;
      } = {},
    ) => {
      const trimmed = text.trim();
      if (
        !trimmed ||
        busy ||
        uploading ||
        (abortRef.current && !abortRef.current.signal.aborted)
      )
        return;
      // The composer shows why; the server would only answer "invalid".
      if (trimmed.length > MAX_MESSAGE_CHARS) return;
      const ready = options.picture
        ? [{ id: options.picture, filename: "Momentaufnahme.jpg" }]
        : options.regenerate || options.spoken || options.retryComputer
          ? []
          : files.filter((file) => file.state === "ready" && file.id);
      // "@Botname message" talks to that bot for this message.
      let targetBot = botId;
      let content = trimmed;
      const mention = room
        ? null
        : trimmed.match(/^@([^\s].{0,79}?)\s+([\s\S]+)$/);
      if (mention) {
        const hit = props.bots.find((bot) => {
          const said = mention[1].toLowerCase();
          return (
            said === bot.name.toLowerCase() ||
            said === displayBotName(bot.name).toLowerCase()
          );
        });
        if (hit) {
          targetBot = hit.id;
          content = mention[2];
        }
      }
      const controller = new AbortController();
      abortRef.current = controller;
      setBusy(true);
      stickRef.current = true;
      const assistantId = `pending-${Date.now()}`;
      setMessages((current) => {
        const last = current[current.length - 1];
        // After a tool decision the card stays and the answer follows it.
        const base =
          options.toolMessageId && !options.again
            ? current
            : options.regenerate
              ? last?.role === "assistant"
                ? current.slice(0, -1)
                : current
              : [
                  ...current,
                  {
                    id: `user-${Date.now()}`,
                    role: "user" as const,
                    content: trimmed,
                    attachments: ready.map((file) => ({
                      id: file.id!,
                      filename: file.filename,
                    })),
                  },
                ];
        return [
          ...base,
          {
            id: assistantId,
            role: "assistant" as const,
            content: "",
            streaming: true,
            botId: targetBot,
            searching: web || /\bhttps?:\/\//i.test(content),
          },
        ];
      });
      if (!options.regenerate && !options.spoken && !options.retryComputer) {
        setInput("");
        setFiles([]);
      }

      // The answer's row; once saved it goes by the id it was saved under.
      let rowId = assistantId;
      const patch = (update: (message: UiMessage) => UiMessage) => {
        const id = rowId;
        setMessages((current) =>
          current.map((message) =>
            message.id === id ? update(message) : message,
          ),
        );
      };
      // The person can write again.
      const release = () => {
        if (abortRef.current === controller) {
          setBusy(false);
          abortRef.current = null;
        }
        notifyUsage();
      };

      let answer = "";
      let spokenUntil = 0;
      let reasoning = "";
      let thinkingStartedAt: number | null = null;
      let thinkingMs: number | null = null;
      let frame = 0;
      const flush = () => {
        frame = 0;
        const snapshotText = answer;
        const snapshotReasoning = reasoning;
        const snapshotThinking = thinkingMs;
        patch((message) => ({
          ...message,
          content: snapshotText,
          reasoning: snapshotReasoning || null,
          thinkingStartedAt,
          thinkingMs: snapshotThinking,
        }));
      };
      const schedule = () => {
        if (!frame) frame = window.requestAnimationFrame(flush);
      };

      let settled = false;
      // Safari in the background drops the connection; the server writes
      // the answer to its end and saves it (reported 2026-11-25). The page
      // then fetches it instead of asking to send again.
      let turnSession: string | null = sessionId;
      const turn = {
        sent: content,
        regenerate: Boolean(options.regenerate),
        sentAt: Date.now(),
      };
      const recover = async (sessionForTurn: string) => {
        patch((message) => ({
          ...message,
          streaming: false,
          error: null,
          notice:
            "Die Verbindung war kurz weg. Die Antwort wird im Hintergrund fertig geschrieben …",
        }));
        const deadline = Date.now() + 4 * 60_000;
        while (Date.now() < deadline) {
          await pauseOrReturn(3_000);
          if (document.visibilityState === "hidden") continue;
          const response = await fetch(`/api/chat/threads/${sessionForTurn}`, {
            cache: "no-store",
          }).catch(() => null);
          const thread = response?.ok
            ? ((await response.json().catch(() => null)) as Thread | null)
            : null;
          const reply = thread ? savedAnswer(thread.messages, turn) : null;
          if (reply) {
            patch(() => ({ ...reply, streaming: false, notice: null }));
            notifyUsage();
            return;
          }
        }
        patch((message) => ({
          ...message,
          notice: null,
          error: "Die Antwort ist nicht angekommen. Bitte noch einmal senden.",
        }));
      };
      try {
        const computerInternet = Boolean(
          targetBot &&
          internetFor === targetBot &&
          room?.network === "internet",
        );
        setInternetFor(null);
        const response = await fetch("/api/chat/stream", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            sessionId,
            message: content,
            botId: targetBot,
            computerInternet,
            regenerate: Boolean(options.regenerate),
            toolMessageId: options.toolMessageId ?? null,
            web,
            attachmentIds: ready.map((file) => file.id),
          }),
          signal: controller.signal,
        });
        if (!response.ok || !response.body) {
          const body = (await response.json().catch(() => null)) as {
            message?: string;
            error?: string;
          } | null;
          patch((message) => ({
            ...message,
            streaming: false,
            error: errorText(response.status, body),
          }));
          return;
        }
        for await (const event of readChatStream(response)) {
          if (event.type === "start") {
            turnSession = event.sessionId;
            setSessionId(event.sessionId);
            setTitle(event.title);
            if (event.created) {
              window.history.replaceState(
                null,
                "",
                `${basePath}?session=${event.sessionId}${callOpen.current ? "&voice=1" : ""}`,
              );
            }
            upsertSession({
              id: event.sessionId,
              title: event.title,
              updatedAt: new Date().toISOString(),
              surface: targetBot ? "bot" : "ai",
              botId: targetBot,
            });
          } else if (event.type === "tool_request") {
            const request = event.request;
            patch((message) => ({ ...message, toolRequest: request }));
          } else if (event.type === "tool_step") {
            const step = event.step;
            patch((message) => {
              const steps = message.toolSteps ?? [];
              const at = steps.findIndex((entry) => entry.id === step.id);
              return {
                ...message,
                searching: false,
                toolSteps:
                  at < 0
                    ? [...steps, step]
                    : steps.map((entry, index) =>
                        index === at ? step : entry,
                      ),
              };
            });
          } else if (event.type === "tool_bundle") {
            const bundle = event.bundle;
            patch((message) => ({
              ...message,
              searching: false,
              toolSteps: undefined,
              toolBundle: bundle,
            }));
          } else if (event.type === "computer") {
            if ("step" in event) {
              const step = event.step;
              patch((message) => ({
                ...message,
                phase: "running",
                runningCommand: undefined,
                computer: [...(message.computer ?? []), step],
              }));
            } else {
              patch((message) => ({
                ...message,
                phase: event.phase,
                runningCommand:
                  event.phase === "running" ? event.command : undefined,
              }));
            }
          } else if (event.type === "artifacts") {
            patch((message) => ({
              ...message,
              computerFiles: event.files,
            }));
          } else if (event.type === "sources") {
            const sources = event.sources;
            patch((message) => ({ ...message, sources, searching: false }));
          } else if (event.type === "reset") {
            reasoning = "";
            if (spokenUntil) hush();
            spokenUntil = 0;
            answer = "";
            thinkingStartedAt = null;
            schedule();
          } else if (event.type === "reasoning") {
            if (thinkingStartedAt === null) {
              thinkingStartedAt = Date.now();
              patch((message) => ({ ...message, searching: false }));
            }
            reasoning += event.text;
            schedule();
          } else if (event.type === "text") {
            if (!answer) patch((message) => ({ ...message, searching: false }));
            if (thinkingStartedAt !== null && thinkingMs === null) {
              thinkingMs = Date.now() - thinkingStartedAt;
            }
            answer += event.text;
            // Start the first complete spoken sentence while the rest streams.
            if (
              options.spoken &&
              callOpen.current &&
              !spokenUntil &&
              answer.length <= 800 &&
              !answer.includes("`")
            ) {
              const end = answer.search(/[.!?]\s+(?=[A-Za-zÄÖÜäöü])/);
              if (end >= 24) {
                spokenUntil = end + 1;
                speak(answer.slice(0, spokenUntil), "start");
              }
            }
            schedule();
          } else if (event.type === "error") {
            settled = true;
            if (frame) window.cancelAnimationFrame(frame);
            flush();
            patch((message) => ({
              ...message,
              streaming: false,
              error: event.message,
            }));
          } else if (event.type === "done") {
            settled = true;
            if (frame) window.cancelAnimationFrame(frame);
            flush();
            const doneAt = Date.now();
            patch((message) => ({
              ...message,
              id: event.messageId ?? message.id,
              streaming: false,
              cached: Boolean(event.cached),
              thinkingMs:
                thinkingMs ??
                (thinkingStartedAt ? doneAt - thinkingStartedAt : null),
            }));
            rowId = event.messageId ?? rowId;
            // The stream may stay open a little: the bot reads the message
            // for something to remember.
            release();
            if (
              (options.spoken ? callOpen.current : readAloudRef.current) &&
              answer
            )
              speak(answer.slice(spokenUntil), spokenUntil ? "end" : "all");
          } else if (event.type === "memory") {
            const remembered = event.facts;
            patch((message) => ({ ...message, remembered }));
          }
        }
        if (!settled && !controller.signal.aborted) {
          if (frame) window.cancelAnimationFrame(frame);
          flush();
          if (turnSession) void recover(turnSession);
          else
            patch((message) => ({
              ...message,
              streaming: false,
              partial: Boolean(message.content),
              error:
                "Die Antwort brach vorzeitig ab. Bitte noch einmal senden.",
            }));
        }
      } catch {
        if (frame) window.cancelAnimationFrame(frame);
        // The answer is there; only what came after it was cut off.
        if (settled) return;
        flush();
        if (!controller.signal.aborted && turnSession)
          void recover(turnSession);
        else
          patch((message) => ({
            ...message,
            streaming: false,
            partial: controller.signal.aborted ? true : message.partial,
            error: controller.signal.aborted
              ? null
              : "Die Verbindung wurde unterbrochen. Bitte noch einmal senden.",
          }));
      } finally {
        patch((message) =>
          message.streaming ? { ...message, streaming: false } : message,
        );
        release();
      }
    },
    [
      basePath,
      botId,
      busy,
      files,
      props.bots,
      internetFor,
      room,
      sessionId,
      speak,
      hush,
      upsertSession,
      uploading,
      web,
    ],
  );

  useEffect(() => {
    sendRef.current = (text, spoken) => void send(text, { spoken });
  }, [send]);

  const toggleReadAloud = () => {
    const next = !readAloud;
    readAloudRef.current = next;
    setReadAloud(next);
    if (!next) voice.hush();
  };

  const latest = messages.at(-1);
  const latestActivity = latest?.role === "assistant" ? latest : undefined;
  const streamingText = messages.some(
    (message) => message.streaming && message.content,
  );
  const orbState: OrbState = voice.listening
    ? "listening"
    : voice.speaking || (streamingText && !voiceOpen)
      ? "speaking"
      : busy
        ? "thinking"
        : "idle";

  // The stop button is the only thing that ends an answer: it tells the
  // server first, then closes the connection (a dropped connection alone
  // lets the answer finish and be saved).
  const stopAnswer = () => {
    if (sessionId)
      void fetch("/api/chat/stop", {
        method: "POST",
        keepalive: true,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId }),
      }).catch(() => undefined);
    abortRef.current?.abort();
  };
  // While an approval is held there is no answer yet: stopping takes the
  // approval back.
  const heldCard = busy
    ? messages.find((message) => message.toolBundle?.status === "held")
    : undefined;
  const stop = () => {
    if (heldCard) void undoBundle(heldCard.id);
    else stopAnswer();
  };

  const regenerate = () => {
    const at = messages.findLastIndex(asksSomething);
    const question = questionOf(messages[at]);
    if (!question) return;
    // Written again after a decided card, the answer still needs to know
    // what came of it.
    const card = messages
      .slice(at, -1)
      .findLast((message) => message.toolBundle ?? message.toolRequest);
    void send(question, {
      regenerate: true,
      again: true,
      toolMessageId: card?.id,
    });
  };

  // The person decides a bot's tool request; approved or not, the bot then
  // answers the same question with what came of it.
  const decideTool = async (messageId: string, approve: boolean) => {
    if (busy || !sessionId) return;
    const index = messages.findIndex((message) => message.id === messageId);
    const question = messages
      .slice(0, Math.max(0, index))
      .reverse()
      .find((message) => message.role === "user");
    const mark = (request: Partial<ToolRequestView>) =>
      setMessages((current) =>
        current.map((message) =>
          message.id === messageId && message.toolRequest
            ? {
                ...message,
                toolRequest: { ...message.toolRequest, ...request },
              }
            : message,
        ),
      );
    mark({ status: approve ? "running" : "denied" });
    try {
      const response = await fetch("/api/chat/tool", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId, messageId, approve }),
      });
      const body = (await response.json().catch(() => null)) as {
        request?: ToolRequestView;
        message?: string;
      } | null;
      if (!response.ok || !body?.request) {
        mark({
          status: "failed",
          error:
            body?.message ?? "Die Freigabe konnte nicht gespeichert werden.",
        });
        return;
      }
      mark(body.request);
    } catch {
      mark({ status: "failed", error: "Keine Verbindung." });
      return;
    }
    if (question)
      void send(question.content, {
        regenerate: true,
        toolMessageId: messageId,
      });
  };

  const heldRef = useRef<{ messageId: string; undone: boolean } | null>(null);
  const updateBundle = (
    messageId: string,
    next: (current: ToolBundleView) => ToolBundleView,
  ) =>
    setMessages((current) =>
      current.map((message) =>
        message.id === messageId && message.toolBundle
          ? { ...message, toolBundle: next(message.toolBundle) }
          : message,
      ),
    );

  /** The seconds to take an approval back are over: now it runs. */
  const bundleRuns = (messageId: string) =>
    updateBundle(messageId, (current) =>
      current.status === "held"
        ? {
            ...current,
            status: "running",
            actions: current.actions.map((action) =>
              action.status === "pending"
                ? { ...action, status: "running" }
                : action,
            ),
          }
        : current,
    );

  /** Take an approval back before anything has run. */
  const undoBundle = async (messageId: string) => {
    const bundle = messages.find(
      (message) => message.id === messageId,
    )?.toolBundle;
    if (!bundle || !sessionId) return false;
    const held = heldRef.current;
    try {
      const response = await fetch("/api/chat/tool", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionId,
          messageId,
          bundleId: bundle.id,
          undo: true,
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        bundle?: ToolBundleView;
      } | null;
      if (!response.ok || !body?.bundle) return false;
      const now = body.bundle;
      if (now.status === "pending" && held?.messageId === messageId) {
        // The request that holds the approval ends by itself and runs
        // nothing; the person can go on right away.
        held.undone = true;
        setBusy(false);
      }
      updateBundle(messageId, () => now);
      return true;
    } catch {
      return false;
    }
  };

  // The person decides a bot's card: after a few seconds in which they can
  // take it back, the approved actions run once each, then the bot answers
  // the same question with what came of them.
  const decideBundle = async (
    messageId: string,
    decisions: ToolDecisionInput[],
  ) => {
    if (busy || !sessionId) return;
    const index = messages.findIndex((message) => message.id === messageId);
    const bundle = messages[index]?.toolBundle;
    if (!bundle || bundle.status !== "pending") return;
    // A routine's card answers the routine's task, not what the person asked
    // some time before it.
    const question = questionOf(
      messages.slice(0, index + 1).findLast(asksSomething),
    );
    const update = (next: (current: ToolBundleView) => ToolBundleView) =>
      updateBundle(messageId, next);
    const byId = new Map(decisions.map((entry) => [entry.id, entry]));
    const failRunning = (error: string) =>
      update((current) => ({
        ...current,
        status: "settled",
        actions: current.actions.map((action) =>
          action.status === "running" || action.status === "pending"
            ? { ...action, status: "failed", error }
            : action,
        ),
      }));
    const held = { messageId, undone: false };
    heldRef.current = held;
    update((current) => ({
      ...current,
      status: decisions.some((entry) => entry.approve) ? "held" : "running",
      actions: current.actions.map((action) => {
        const decision = byId.get(action.id);
        return decision?.approve
          ? {
              ...action,
              arguments: decision.arguments ?? action.arguments,
            }
          : { ...action, status: "denied" };
      }),
    }));
    // Nothing else is sent until the card has run: the answer follows it.
    setBusy(true);
    let settled = false;
    try {
      const response = await fetch("/api/chat/tool", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionId,
          messageId,
          bundleId: bundle.id,
          decisions,
        }),
      });
      const body = (await response.json().catch(() => null)) as {
        bundle?: ToolBundleView;
        message?: string;
      } | null;
      if (held.undone) return;
      if (response.ok && body?.bundle) {
        const next = body.bundle;
        update(() => next);
        settled = next.status === "settled";
      } else {
        failRunning(
          body?.message ?? "Die Freigabe konnte nicht gespeichert werden.",
        );
      }
    } catch {
      if (held.undone) return;
      failRunning(
        "Keine Verbindung. Lade den Chat neu, um zu sehen, was ausgeführt wurde.",
      );
    } finally {
      // Taken back, the chat may already be busy with the next message.
      if (!held.undone) setBusy(false);
    }
    if (settled && question)
      void send(question, {
        regenerate: true,
        toolMessageId: messageId,
      });
  };

  // An answer with code goes to Code as a task: the question, then the
  // answer as context (Code takes up to 1,500 characters; the person picks
  // the repository there).
  const handoff = (answer: string) => {
    const lastUser = [...messages]
      .reverse()
      .find((message) => message.role === "user");
    const task = [
      lastUser ? `Aufgabe: ${lastUser.content.slice(0, 600)}` : "",
      `Kontext aus dem Chat:\n${answer}`,
    ]
      .filter(Boolean)
      .join("\n\n")
      .slice(0, 1500);
    router.push(`/app/coding?new=1&task=${encodeURIComponent(task)}` as Route);
  };

  const empty = messages.length === 0;
  const lastIndex = messages.length - 1;

  const tooLong = input.trim().length > MAX_MESSAGE_CHARS;
  const composer = (
    <form
      className={cx(
        "ac-composer",
        busy && "ac-composer-busy",
        dragging && "ac-composer-drop",
      )}
      onSubmit={(event) => {
        event.preventDefault();
        void send(input);
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        setDragging(false);
        void upload([...event.dataTransfer.files]);
      }}
    >
      {activeBot && !room ? (
        <div className="ac-bot-active">
          <Bot size={14} aria-hidden="true" />
          <span>
            Mit <strong>{displayBotName(activeBot.name)}</strong>
          </span>
          <button
            type="button"
            className="ac-bot-clear"
            onClick={() => setBotId(null)}
            aria-label="Bot abwählen"
          >
            ×
          </button>
        </div>
      ) : null}
      {files.length ? (
        <ul className="ac-files" aria-label="Dateien für die nächste Nachricht">
          {files.map((file) => (
            <li
              key={file.key}
              className={cx(
                "ac-file",
                file.state === "error" && "ac-file-error",
              )}
              title={file.note ?? undefined}
            >
              {file.state === "uploading" ? (
                <Loader2 size={13} className="ac-spin" aria-hidden="true" />
              ) : (
                <FileText size={13} aria-hidden="true" />
              )}
              <span>{file.filename}</span>
              {file.note ? (
                <span className="ac-file-note">{file.note}</span>
              ) : null}
              <button
                type="button"
                className="ac-file-remove"
                onClick={() => removeFile(file.key)}
                aria-label={`${file.filename} entfernen`}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <textarea
        ref={textareaRef}
        className="ac-input"
        value={input}
        rows={1}
        placeholder={
          voice.listening
            ? "Ich höre zu …"
            : activeBot
              ? `Nachricht an ${displayBotName(activeBot.name)}`
              : "Wobei kann ich dir helfen?"
        }
        aria-label="Nachricht"
        onChange={(event) => setInput(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            void send(input);
          }
          if (event.key === "Escape" && busy) {
            event.preventDefault();
            stop();
          }
        }}
      />
      <div className="ac-composer-bar">
        <input
          ref={fileRef}
          type="file"
          multiple
          accept={FILE_TYPES}
          hidden
          onChange={(event) => {
            const picked = [...(event.target.files ?? [])];
            event.target.value = "";
            if (picked.length) void upload(picked);
          }}
        />
        <button
          type="button"
          className="ac-tool"
          onClick={() => fileRef.current?.click()}
          aria-label="Datei anhängen"
          title="Datei anhängen (PDF, Text, CSV, Code)"
        >
          <Paperclip size={19} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={cx("ac-tool", web && "ac-tool-on")}
          onClick={() => setWeb((value) => !value)}
          aria-pressed={web}
          aria-label="Web"
          title="Für die Antwort im Web suchen und Quellen nennen"
        >
          <Globe size={18} aria-hidden="true" />
          <span>Web</span>
        </button>
        {room ? null : (
          <span
            className="ac-auto"
            title="Osirus wählt für jede Aufgabe das passende Modell"
          >
            <Sparkles size={13} aria-hidden="true" />
            {activeBot ? displayBotName(activeBot.name) : "Auto"}
          </span>
        )}
        <span className="ac-composer-spacer" />
        {voice.dictation ? (
          <button
            type="button"
            className={cx("ac-tool", voice.listening && "ac-tool-on")}
            onClick={() =>
              voice.listening ? voice.stopListening() : voice.listen()
            }
            aria-pressed={voice.listening}
            aria-label={voice.listening ? "Diktat beenden" : "Diktieren"}
            title="Diktieren über die Spracherkennung deines Browsers"
          >
            <Mic size={19} aria-hidden="true" />
          </button>
        ) : null}
        {room && voice.speech ? (
          <button
            type="button"
            className={cx("ac-tool", readAloud && "ac-tool-on")}
            onClick={toggleReadAloud}
            aria-pressed={readAloud}
            aria-label="Vorlesen"
            title={`${displayBotName(room.bot.name)} antwortet laut; ein gesprochener Satz wird gleich gesendet`}
          >
            {readAloud ? (
              <Volume2 size={16} aria-hidden="true" />
            ) : (
              <VolumeX size={16} aria-hidden="true" />
            )}
            <span>Vorlesen</span>
          </button>
        ) : null}
        {input.length > MAX_MESSAGE_CHARS * 0.9 ? (
          <span
            className={cx("ac-limit", tooLong && "ac-limit-over")}
            role="status"
          >
            {tooLong
              ? "Zu lang: kürze den Text oder hänge ihn als Datei an. "
              : null}
            {input.length.toLocaleString("de-DE")} /{" "}
            {MAX_MESSAGE_CHARS.toLocaleString("de-DE")}
          </span>
        ) : null}
        {busy ? (
          <button
            type="button"
            className="ac-send ac-send-stop"
            onClick={stop}
            aria-label={heldCard ? "Freigabe zurücknehmen" : "Antwort stoppen"}
            title={
              heldCard ? "Freigabe zurücknehmen (Esc)" : "Antwort stoppen (Esc)"
            }
          >
            <Square size={14} aria-hidden="true" />
          </button>
        ) : (
          <button
            type="submit"
            className="ac-send"
            disabled={!input.trim() || uploading || tooLong}
            aria-label="Senden"
          >
            <ArrowUp size={21} aria-hidden="true" />
          </button>
        )}
      </div>
    </form>
  );

  return (
    <div className={cx("ac", empty && "ac-empty", room && "bot-room")}>
      <TopBar
        title={
          room ? (
            <span className="room-heading">
              <BotOrb seed={room.bot.id} size={29} state={orbState} />
              <span className="truncate">
                {displayBotName(room.bot.name)}
                {room.role ? (
                  <span className="room-role">{room.role}</span>
                ) : null}
              </span>
            </span>
          ) : (
            (title ?? "Agents")
          )
        }
        titleAs={room && !empty ? "h1" : "p"}
        actions={
          <>
            {room ? (
              <>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm room-action"
                  aria-label="Anrufen"
                  aria-haspopup="dialog"
                  ref={callButton}
                  onClick={toggleCall}
                >
                  <Phone size={16} aria-hidden="true" />
                  <span>Anrufen</span>
                </button>
                <RoomTools
                  name={displayBotName(room.bot.name)}
                  tools={[
                    {
                      label: "Computer",
                      icon: Terminal,
                      expanded: computerOpen,
                      open: () => setComputerOpen((open) => !open),
                    },
                    {
                      label: "Routinen",
                      icon: CalendarClock,
                      open: () => setRoutinesOpen(true),
                    },
                    {
                      label: "Gedächtnis",
                      icon: Brain,
                      open: () => setMemoryOpen(true),
                    },
                  ]}
                />
              </>
            ) : null}
            {sessionId && !busy && messages.length ? (
              <ShareDialog sessionId={sessionId} />
            ) : null}
          </>
        }
      />
      {room && voiceOpen ? (
        <VoiceRoom
          bot={room.bot.id}
          name={displayBotName(room.bot.name)}
          role={room.role}
          voice={voice}
          interrupt={stopAnswer}
          sendImage={(picture, question) =>
            void send(question, { spoken: true, picture })
          }
          state={orbState}
          busy={busy || uploading}
          transcript={transcript}
          notice={
            latestActivity?.toolRequest?.status === "pending" ||
            latestActivity?.toolBundle?.status === "pending"
              ? "Öffne den Chat, um die Anfrage zu prüfen."
              : latestActivity?.error
          }
          onClose={toggleCall}
        />
      ) : voice.error ? (
        <p className="ac-call" role="alert">
          {voice.error}
        </p>
      ) : null}
      {room && routinesOpen ? (
        <RoutinesDrawer
          botId={room.bot.id}
          botName={displayBotName(room.bot.name)}
          onClose={() => setRoutinesOpen(false)}
        />
      ) : null}
      {room && memoryOpen ? (
        <MemoryDrawer
          botId={room.bot.id}
          botName={displayBotName(room.bot.name)}
          onClose={() => setMemoryOpen(false)}
        />
      ) : null}
      {room && computerOpen ? (
        <BotComputerDrawer
          botId={room.bot.id}
          botName={displayBotName(room.bot.name)}
          activity={latestActivity}
          network={room.network}
          approved={internetFor === room.bot.id}
          grant={(allowed) => setInternetFor(allowed ? room.bot.id : null)}
          retry={
            !busy && latestActivity?.phase === "failed"
              ? () => {
                  const question = messages.findLast(
                    (item) => item.role === "user",
                  );
                  if (question)
                    void send(question.content, { retryComputer: true });
                }
              : undefined
          }
          onClose={() => setComputerOpen(false)}
        />
      ) : null}
      <div className="ac-scroll" ref={scrollRef} onScroll={onScroll}>
        {empty && room ? (
          <div className="ac-hero room-hero">
            <BotOrb
              seed={room.bot.id}
              size={96}
              state={orbState}
              className="room-hero-orb"
            />
            <h1 className="ac-hero-title">{displayBotName(room.bot.name)}</h1>
            <p className="ac-hero-sub">{room.role ?? "Dein Bot"}</p>
            {composer}
            <div className="ac-suggestions">
              {ROOM_SUGGESTIONS.map(({ prompt, label }, index) => (
                <button
                  key={label}
                  title={prompt}
                  type="button"
                  className="ac-chip"
                  style={{ ["--d" as string]: `${index * 50}ms` }}
                  onClick={() => {
                    setInput(prompt);
                    textareaRef.current?.focus();
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            {room.conversations.length ? (
              <nav className="room-history" aria-label="Eure Unterhaltungen">
                <p className="overline">Eure Unterhaltungen</p>
                <ul>
                  {room.conversations.slice(0, 8).map((conversation) => (
                    <li key={conversation.id}>
                      <button
                        type="button"
                        onClick={() =>
                          void openThread({
                            ...conversation,
                            surface: "bot",
                            botId: room.bot.id,
                          })
                        }
                      >
                        <span className="truncate">{conversation.title}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
            ) : null}
          </div>
        ) : empty ? (
          <div className="ac-hero">
            <div className="ac-hero-mark" aria-hidden="true" />
            <h1 className="ac-hero-title">
              {greeting(props.greetingName, hour)}
            </h1>
            {composer}
            <div className="ac-suggestions">
              {SUGGESTIONS.map(({ prompt, label, icon: Icon }, index) => (
                <button
                  key={label}
                  title={prompt}
                  type="button"
                  className="ac-chip"
                  style={{ ["--d" as string]: `${index * 50}ms` }}
                  onClick={() => {
                    setInput(prompt);
                    textareaRef.current?.focus();
                  }}
                >
                  <Icon size={16} aria-hidden="true" />
                  {label}
                </button>
              ))}
            </div>
            {props.bots.length ? (
              <div className="ac-bots" aria-label="Deine Bots">
                {props.bots.map((bot) => (
                  <button
                    key={bot.id}
                    type="button"
                    className={cx(
                      "ac-bot-chip",
                      bot.id === botId && "ac-bot-chip-on",
                    )}
                    aria-pressed={bot.id === botId}
                    onClick={() => setBotId(bot.id === botId ? null : bot.id)}
                  >
                    <BotOrb seed={bot.id} size={21} />
                    <span className="truncate">{displayBotName(bot.name)}</span>
                  </button>
                ))}
                <Link
                  href={"/app/agents" as Route}
                  className="ac-bot-chip ac-bot-chip-ghost"
                >
                  Bots verwalten <ChevronRight size={14} aria-hidden="true" />
                </Link>
              </div>
            ) : (
              <Link href={"/app/agents" as Route} className="ac-bots-hint">
                <Bot size={14} aria-hidden="true" /> Eigenen Bot erstellen
              </Link>
            )}
          </div>
        ) : (
          <div className="ac-thread" aria-live="polite">
            {messages.map((message, index) => (
              <MessageView
                key={message.id}
                message={message}
                botName={
                  message.botId
                    ? displayBotName(
                        botsById.get(message.botId)?.name ??
                          (room?.bot.id === message.botId ? room.bot.name : ""),
                      )
                    : null
                }
                botSeed={message.botId ?? null}
                isLast={index === lastIndex}
                busy={busy}
                onRegenerate={regenerate}
                onHandoff={handoff}
                onToolDecision={decideTool}
                onBundleDecision={decideBundle}
                onBundleUndo={undoBundle}
                onBundleHoldOver={bundleRuns}
              />
            ))}
          </div>
        )}
      </div>
      {empty ? null : (
        <div className="ac-dock">
          {!atBottom ? (
            <button
              type="button"
              className="ac-jump"
              onClick={scrollToBottom}
              aria-label="Zum Ende springen"
            >
              <ArrowDown size={16} aria-hidden="true" />
            </button>
          ) : null}
          {composer}
          <p className="ac-footnote">
            Osirus kann Fehler machen. Wichtige Ergebnisse prüfen.
          </p>
        </div>
      )}
    </div>
  );
}
