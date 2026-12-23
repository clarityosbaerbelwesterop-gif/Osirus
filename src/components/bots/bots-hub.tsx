"use client";

import { Menu } from "@base-ui/react/menu";
import {
  Ellipsis,
  Pause,
  Pencil,
  Phone,
  Play,
  Plus,
  Search,
  Trash2,
  Users,
  X,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  BOT_NAME_FALLBACK,
  MAX_GROUP_BOTS,
  defaultGroupBotIds,
  displayBotName,
} from "@/lib/agents/bot-name";
import {
  hubThreads,
  // A row shows the bot and its last message, never its model.
  type HubBot,
  type HubGroup,
  type HubUsage,
} from "@/lib/agents/hub";
import { relativeTime } from "@/lib/ui/labels";
import { BOT_ROLES, type BotRoleId } from "@/lib/agents/roles";
import { cx } from "../ui/cx";
import { BotOrb } from "./bot-orb";

async function readError(response: Response, fallback: string) {
  const body = (await response.json().catch(() => ({}))) as {
    message?: string;
  };
  return body?.message ?? fallback;
}

function CreateBot({
  initialRole,
  onCancel,
}: {
  initialRole: BotRoleId;
  onCancel: () => void;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [role, setRole] = useState<BotRoleId>(initialRole);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rolePrompt = BOT_ROLES.find((item) => item.id === role)?.prompt ?? "";

  const create = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          systemPrompt: [rolePrompt, prompt.trim()]
            .filter(Boolean)
            .join("\n\n"),
          modelId: "auto",
        }),
      });
      if (!response.ok) {
        setError(
          await readError(response, "Der Bot konnte nicht angelegt werden."),
        );
        return;
      }
      const body = (await response.json()) as { agent?: { id: string } };
      if (body.agent?.id) router.push(`/app/agents/${body.agent.id}` as Route);
      else setError("Der Bot konnte nicht angelegt werden.");
    } catch {
      setError(
        "Verbindung unterbrochen. Prüfe, ob dein Bot schon in der Liste steht.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="card card-pad hub-form"
      aria-label="Neuer Bot"
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <div className="hub-form-preview" aria-hidden="true">
        <BotOrb
          seed={name.trim() || "neu"}
          size={52}
          state={name.trim() ? "listening" : "idle"}
        />
      </div>
      <label className="field">
        <span className="field-label">Name</span>
        <input
          className="input"
          autoFocus
          aria-label="Name des Bots"
          value={name}
          maxLength={80}
          placeholder="z. B. Ada"
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className="field">
        <span className="field-label">Rolle</span>
        <select
          className="select"
          aria-label="Rolle des Bots"
          value={role}
          onChange={(event) => setRole(event.target.value as BotRoleId)}
        >
          {BOT_ROLES.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">
          {role === "custom" ? "Anweisungen" : "Zusätzliche Anweisungen"}
        </span>
        <textarea
          className="textarea"
          rows={4}
          maxLength={4000}
          aria-label="Anweisungen"
          value={prompt}
          placeholder={
            role === "custom"
              ? "Was macht der Bot, wie antwortet er?"
              : "Optional: Ton, Schwerpunkte, Regeln"
          }
          onChange={(event) => setPrompt(event.target.value)}
        />
      </label>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="hub-form-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Abbrechen
        </button>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={
            busy || !name.trim() || (role === "custom" && !prompt.trim())
          }
        >
          {busy ? "Wird angelegt…" : "Bot anlegen und chatten"}
        </button>
      </div>
    </form>
  );
}

function CreateGroup({
  bots,
  onCancel,
}: {
  bots: HubBot[];
  onCancel: () => void;
}) {
  const router = useRouter();
  const active = bots.filter((bot) => bot.status === "active");
  const [title, setTitle] = useState("Team");
  const [selected, setPicked] = useState<string[]>(() =>
    defaultGroupBotIds(bots),
  );
  const picked = selected.filter((id) => active.some((bot) => bot.id === id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/group-chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: title.trim(), agentIds: picked }),
      });
      if (!response.ok) {
        setError(
          await readError(response, "Der Gruppenchat wurde nicht angelegt."),
        );
        return;
      }
      const body = (await response.json()) as { chat?: { id: string } };
      if (body.chat?.id)
        router.push(`/app/agents/groups/${body.chat.id}` as Route);
      else setError("Der Gruppenchat wurde nicht angelegt.");
    } catch {
      setError(
        "Verbindung unterbrochen. Prüfe, ob dein Gruppenchat schon in der Liste steht.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="card card-pad hub-form"
      aria-label="Neuer Gruppenchat"
      onSubmit={(event) => {
        event.preventDefault();
        void create();
      }}
    >
      <label className="field">
        <span className="field-label">Titel</span>
        <input
          className="input"
          autoFocus
          aria-label="Titel des Gruppenchats"
          value={title}
          maxLength={120}
          onChange={(event) => setTitle(event.target.value)}
        />
      </label>
      <fieldset className="hub-pick">
        <legend>
          Wer ist dabei?
          {active.length > MAX_GROUP_BOTS &&
            ` Wähle bis zu ${MAX_GROUP_BOTS} Bots aus.`}
        </legend>
        {active.map((bot) => {
          const on = picked.includes(bot.id);
          return (
            <button
              key={bot.id}
              type="button"
              className={cx("hub-pick-bot", on && "hub-pick-bot-on")}
              aria-pressed={on}
              disabled={!on && picked.length >= MAX_GROUP_BOTS}
              onClick={() =>
                setPicked((current) =>
                  on
                    ? current.filter((id) => id !== bot.id)
                    : [...current, bot.id],
                )
              }
            >
              <BotOrb seed={bot.id} size={20} />
              {displayBotName(bot.name)}
            </button>
          );
        })}
      </fieldset>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="hub-form-actions">
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Abbrechen
        </button>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={busy || !title.trim() || picked.length === 0}
        >
          {busy ? "Wird angelegt…" : "Gruppenchat öffnen"}
        </button>
      </div>
    </form>
  );
}

const dismissalKey = "osirus:bot-weekly-usage";
const subscribeNever = () => () => undefined;
function dismissedInTab() {
  try {
    return sessionStorage.getItem(dismissalKey) === "1";
  } catch {
    return false;
  }
}

function UsageNotice({ usage }: { usage: HubUsage }) {
  const [closed, setClosed] = useState(false);
  const dismissed = useSyncExternalStore(
    subscribeNever,
    dismissedInTab,
    () => false,
  );
  if (closed || dismissed) return null;
  const fullAt = new Date(usage.fullAt).toLocaleString("de-DE", {
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Berlin",
  });
  return (
    <section className="hub-usage" aria-label="Wochenlimit">
      <div>
        <strong>Du hast {usage.percent} % deines Wochenlimits genutzt.</strong>
        <p>
          Ohne weitere Nutzung hast du am{" "}
          <time dateTime={usage.fullAt}>{fullAt} Uhr</time> wieder das volle
          Limit.
        </p>
      </div>
      {usage.upgradeAvailable && (
        <Link
          className="btn btn-secondary"
          href={"/app/settings#plan-heading" as Route}
        >
          Upgrade
        </Link>
      )}
      <button
        type="button"
        className="icon-btn"
        aria-label="Hinweis schließen"
        onClick={() => {
          setClosed(true);
          try {
            sessionStorage.setItem(dismissalKey, "1");
          } catch {
            // The notice remains closed on this page even when storage is disabled.
          }
        }}
      >
        <X size={18} />
      </button>
    </section>
  );
}

function BotActions({
  bot,
  onChange,
  onDelete,
}: {
  bot: HubBot;
  onChange: (bot: HubBot) => void;
  onDelete: () => void;
}) {
  const name = displayBotName(bot.name);
  const paused = bot.status === "paused";
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const editor = useRef<HTMLInputElement>(null);
  const save = async (
    change: { name: string } | { status: HubBot["status"] } | null,
  ) => {
    if (busy) return;
    if (
      !change &&
      !window.confirm(
        `${name} und die Dateien auf dem Bot-Computer löschen? Die Chats bleiben im Verlauf.`,
      )
    )
      return;
    setBusy(true);
    setError(null);
    const response = await fetch(
      `/api/agents/${bot.id}`,
      change
        ? {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(change),
          }
        : { method: "DELETE" },
    ).catch(() => null);
    if (!response?.ok) {
      const fallback = change
        ? "Die Änderung wurde nicht gespeichert."
        : "Der Bot konnte nicht gelöscht werden.";
      setError(response ? await readError(response, fallback) : fallback);
      setBusy(false);
      return;
    }
    if (!change) {
      onDelete();
      return;
    }
    const body = (await response.json().catch(() => null)) as {
      agent?: { name?: string };
    } | null;
    onChange({
      ...bot,
      ...change,
      name: body?.agent?.name ?? ("name" in change ? change.name : bot.name),
    });
    setDraft(null);
    setBusy(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };

  const cancel = () => {
    setDraft(null);
    setError(null);
    trigger.current?.focus();
  };
  return (
    <>
      <div className="hub-actions">
        {!paused && (
          <Link
            className="icon-btn hub-call"
            href={`/app/agents/${bot.id}?voice=1` as Route}
            aria-label={`${name} anrufen`}
            title="Anrufen"
          >
            <Phone size={17} aria-hidden="true" />
          </Link>
        )}
        <Menu.Root>
          <Menu.Trigger
            ref={trigger}
            className="icon-btn"
            aria-label={`Aktionen für ${name}`}
            disabled={busy}
          >
            <Ellipsis size={20} aria-hidden="true" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Positioner
              className="menu-positioner"
              sideOffset={4}
              align="end"
            >
              <Menu.Popup
                className="menu hub-menu"
                finalFocus={() => editor.current ?? trigger.current}
              >
                <Menu.Item
                  className="menu-item"
                  onClick={() => {
                    setError(null);
                    setDraft(name === BOT_NAME_FALLBACK ? "" : name);
                  }}
                >
                  <Pencil size={16} />
                  Umbenennen
                </Menu.Item>
                <Menu.Item
                  className="menu-item"
                  onClick={() =>
                    void save({ status: paused ? "active" : "paused" })
                  }
                >
                  {paused ? <Play size={16} /> : <Pause size={16} />}
                  {paused ? "Fortsetzen" : "Pausieren"}
                </Menu.Item>
                <Menu.Item
                  className="menu-item hub-delete"
                  onClick={() => void save(null)}
                >
                  <Trash2 size={16} />
                  Löschen
                </Menu.Item>
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.Root>
      </div>
      {draft !== null && (
        <form
          className="hub-rename"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.trim()) void save({ name: draft.trim() });
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !busy) cancel();
          }}
        >
          <input
            ref={editor}
            autoFocus
            className="input"
            aria-label={`Neuer Name für ${name}`}
            value={draft}
            maxLength={80}
            onChange={(event) => setDraft(event.target.value)}
            disabled={busy}
          />
          <button
            className="btn btn-primary"
            type="submit"
            disabled={busy || !draft.trim()}
          >
            Speichern
          </button>
          <button
            className="icon-btn"
            type="button"
            disabled={busy}
            onClick={cancel}
            aria-label="Umbenennen abbrechen"
          >
            <X size={18} />
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </>
  );
}

function GroupOrbs({ group }: { group: HubGroup }) {
  return (
    <span className="hub-orbs" aria-hidden="true">
      {group.members.length ? (
        group.members
          .slice(0, 3)
          .map((member) => (
            <BotOrb key={member.id} seed={member.id} size={30} />
          ))
      ) : (
        <Users size={24} />
      )}
    </span>
  );
}

export function BotsHub(props: {
  bots: HubBot[];
  groups: HubGroup[];
  usage?: HubUsage | null;
  now?: number;
}) {
  const [bots, setBots] = useState(props.bots);
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<BotRoleId | "group" | null>(null);
  const [now, setNow] = useState(props.now);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const rows = hubThreads(bots, props.groups, query);
  const creating = form !== null && form !== "group";
  const empty = !bots.length && !props.groups.length;
  return (
    <div className="hub">
      <div className="hub-head">
        {!empty && (
          <div className="hub-search">
            <Search size={17} aria-hidden="true" />
            <input
              ref={search}
              type="search"
              aria-label="Bots und Gruppen suchen"
              placeholder="Bots und Gruppen suchen"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                className="icon-btn"
                type="button"
                aria-label="Suche löschen"
                onClick={() => {
                  setQuery("");
                  search.current?.focus();
                }}
              >
                <X size={16} />
              </button>
            )}
          </div>
        )}
        <button
          type="button"
          className="btn btn-primary"
          aria-expanded={creating}
          onClick={() => setForm(creating ? null : "software")}
        >
          <Plus size={16} aria-hidden="true" /> Neuer Bot
        </button>
        {!empty && (
          <button
            type="button"
            className="btn btn-secondary"
            aria-expanded={form === "group"}
            disabled={!bots.some((bot) => bot.status === "active")}
            onClick={() => setForm(form === "group" ? null : "group")}
          >
            <Users size={16} aria-hidden="true" /> Neuer Gruppenchat
          </button>
        )}
      </div>
      {props.usage && <UsageNotice usage={props.usage} />}
      {form === "group" ? (
        <CreateGroup bots={bots} onCancel={() => setForm(null)} />
      ) : (
        form && <CreateBot initialRole={form} onCancel={() => setForm(null)} />
      )}
      {empty ? (
        !form && (
          <section className="hub-empty">
            <BotOrb seed="Willkommen" size={76} />
            <h2>Wobei soll dein erster Bot helfen?</h2>
            <p>
              Wähle eine Rolle oder beschreibe selbst, was dein Bot tun soll.
            </p>
            <div>
              {BOT_ROLES.filter((role) =>
                ["software", "writer", "support", "custom"].includes(role.id),
              ).map((role) => (
                <button
                  type="button"
                  className="btn btn-secondary"
                  key={role.id}
                  onClick={() => setForm(role.id)}
                >
                  {role.label}
                </button>
              ))}
            </div>
          </section>
        )
      ) : !rows.length ? (
        <p role="status" className="hub-empty">
          Keine Treffer
        </p>
      ) : (
        <ul className="hub-list" aria-label="Bots und Gruppenchats">
          {rows.map((row) => {
            const bot = "bot" in row ? row.bot : null;
            return (
              <li
                className="hub-thread"
                key={`${bot ? "bot" : "group"}:${row.id}`}
              >
                <Link
                  href={
                    (bot
                      ? `/app/agents/${row.id}${bot.unread?.sessionId ? `?session=${bot.unread.sessionId}` : ""}`
                      : `/app/agents/groups/${row.id}`) as Route
                  }
                  className="hub-link"
                >
                  {"group" in row ? (
                    <GroupOrbs group={row.group} />
                  ) : (
                    <BotOrb seed={row.id} size={48} />
                  )}
                  <span className="hub-info">
                    <span className="hub-name">
                      <strong>{row.name}</strong>
                      {bot && <span className="sr-only">: Chat öffnen, </span>}
                      {bot?.unread && (
                        <span className="hub-unread">
                          <span className="sr-only">neue Nachricht, </span>
                        </span>
                      )}
                      <span className="hub-role">{row.role}</span>
                      {bot?.status === "paused" && (
                        <span className="badge">Pausiert</span>
                      )}
                    </span>
                    <span className="hub-preview">{row.preview}</span>
                    {row.at && (
                      <time dateTime={row.at}>{relativeTime(row.at, now)}</time>
                    )}
                  </span>
                </Link>
                {bot && (
                  <BotActions
                    bot={bot}
                    onChange={(updated) =>
                      setBots((current) =>
                        current.map((item) =>
                          item.id === updated.id ? updated : item,
                        ),
                      )
                    }
                    onDelete={() => {
                      setBots((current) =>
                        current.filter((item) => item.id !== bot.id),
                      );
                      setForm(null);
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
