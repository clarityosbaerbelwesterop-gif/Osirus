"use client";

import { CalendarClock, Plus, X } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  HOURLY,
  WEEKDAYS,
  type RoutineCadence,
} from "@/lib/agents/routine-schedule";
import {
  ROUTINE_TEMPLATES,
  type RoutineStatus,
  type RoutineView,
} from "@/lib/agents/routines";

// A bot's routines: when it writes on its own, and about what. Everything
// goes through /api/agents/{id}/routines.

type Data = {
  routines: RoutineView[];
  allowance: { routines: number; hourly: boolean; used: number };
};

type Draft = {
  /** Set when an existing routine is changed. */
  id?: string;
  name: string;
  objective: string;
  cadence: RoutineCadence;
  time: string;
  weekday: number;
  web: boolean;
};

const CADENCES: ReadonlyArray<[RoutineCadence, string]> = [
  ["weekdays", "Werktags"],
  ["daily", "Jeden Tag"],
  ["weekly", "Jede Woche"],
  ["hourly", "Stündlich"],
];

const STATUS: Record<RoutineStatus, string> = {
  running: "Läuft gerade …",
  completed: "Zuletzt geschrieben",
  quiet: "Zuletzt gab es nichts Neues",
  skipped: "Zuletzt ausgelassen, dein Kontingent war aufgebraucht",
  missed: "Der letzte Termin ist ausgefallen",
  failed: "Hat zuletzt nicht geklappt",
};

const NO_CONNECTION =
  "Verbindung unterbrochen. Prüfe den Stand vor einem neuen Versuch.";

function moment(iso: string, timeZone: string) {
  return new Date(iso).toLocaleString("de-DE", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Due and not finished: its time has come, the next one is not set yet. */
const atWork = (routine: RoutineView) =>
  routine.enabled &&
  (routine.lastStatus === "running" ||
    (routine.nextRunAt !== null &&
      Date.parse(routine.nextRunAt) <= Date.now()));

const draftOf = (routine: RoutineView): Draft => ({
  id: routine.id,
  name: routine.name,
  objective: routine.objective,
  cadence: routine.schedule.cadence,
  time: routine.schedule.time,
  weekday: routine.schedule.weekday ?? 5,
  web: routine.web,
});

export function RoutinesDrawer(props: {
  botId: string;
  botName: string;
  onClose: () => void;
}) {
  const { botId, botName } = props;
  const drawer = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Data | null>(null);
  const [working, setWorking] = useState<ReadonlySet<string>>(new Set());
  const [offline, setOffline] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const url = `/api/agents/${botId}/routines`;

  useEffect(() => {
    const element = drawer.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const response = await fetch(url, { cache: "no-store", signal });
        if (!response.ok) throw new Error();
        const next = (await response.json()) as Data;
        setData(next);
        setWorking(
          new Set(next.routines.filter(atWork).map((routine) => routine.id)),
        );
        setOffline(false);
      } catch {
        if (!signal?.aborted) setOffline(true);
      }
    },
    [url],
  );
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => void load(controller.signal), 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [load]);
  const active = working.size > 0;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 4_000);
    return () => clearInterval(timer);
  }, [active, load]);

  /** One request; true when it worked. Says why when it did not. */
  const change = async (
    path: string,
    method: "POST" | "PATCH" | "DELETE",
    body?: unknown,
  ) => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(path, {
        method,
        ...(body
          ? {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }
          : {}),
      });
      if (!response.ok) {
        const answer = (await response.json().catch(() => null)) as {
          message?: string;
        } | null;
        setError(
          answer?.message ?? "Nicht gespeichert. Bitte versuche es erneut.",
        );
        return false;
      }
      await load();
      return true;
    } catch {
      setError(NO_CONNECTION);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    const { id, name, objective, web, cadence, time, weekday } = draft;
    const done = await change(
      id ? `${url}/${id}` : url,
      id ? "PATCH" : "POST",
      {
        name: name.trim(),
        objective: objective.trim(),
        web,
        schedule: {
          cadence,
          time,
          ...(cadence === "weekly" ? { weekday } : {}),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      },
    );
    if (!done) return;
    setDraft(null);
    setNotice(id ? "Gespeichert." : `${botName} meldet sich ab jetzt selbst.`);
  };

  const full = data ? data.allowance.used >= data.allowance.routines : false;
  return (
    <dialog
      className="bc-drawer"
      ref={drawer}
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
      aria-label={`Routinen von ${botName}`}
    >
      <header className="bc-head">
        <CalendarClock size={16} aria-hidden="true" />
        <p className="bc-title">Routinen · {botName}</p>
        <button
          type="button"
          className="bc-icon"
          onClick={props.onClose}
          aria-label="Schließen"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="bc-body rt">
        <p className="rt-lede">
          {botName} meldet sich zu festen Zeiten von selbst. Was etwas ändert
          oder verschickt, wartet immer auf deine Freigabe.
        </p>
        {offline ? (
          <p role="alert" className="form-error">
            Die Routinen sind gerade nicht erreichbar.{" "}
            <button
              type="button"
              className="bc-link"
              onClick={() => void load()}
            >
              Erneut versuchen
            </button>
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="form-error">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="rt-notice">
            {notice}
          </p>
        ) : null}
        {draft ? (
          <RoutineForm
            draft={draft}
            hourly={data?.allowance.hourly ?? false}
            busy={busy}
            onChange={setDraft}
            onCancel={() => {
              setDraft(null);
              setError(null);
            }}
            onSubmit={save}
            onDelete={async () => {
              const { id, name } = draft;
              if (
                id &&
                window.confirm(
                  `Routine „${name}“ löschen? Ihre Nachrichten bleiben im Chat.`,
                ) &&
                (await change(`${url}/${id}`, "DELETE"))
              )
                setDraft(null);
            }}
          />
        ) : data ? (
          <>
            {data.routines.length ? (
              <ul className="rt-list" aria-label="Deine Routinen">
                {data.routines.map((routine) => (
                  <RoutineItem
                    key={routine.id}
                    routine={routine}
                    botId={botId}
                    working={working.has(routine.id)}
                    busy={busy}
                    onToggle={(enabled) =>
                      void change(`${url}/${routine.id}`, "PATCH", { enabled })
                    }
                    onEdit={() => {
                      setError(null);
                      setNotice(null);
                      setDraft(draftOf(routine));
                    }}
                    onTry={() => void change(`${url}/${routine.id}`, "POST")}
                  />
                ))}
              </ul>
            ) : null}
            <section className="rt-new" aria-labelledby="rt-new-title">
              <h3 id="rt-new-title">Neue Routine</h3>
              {full ? (
                <p>
                  Du nutzt {data.allowance.used} von {data.allowance.routines}{" "}
                  {data.allowance.routines === 1 ? "Routine" : "Routinen"}{" "}
                  deines Plans.{" "}
                  <Link href={"/app/settings#plan-heading" as Route}>
                    Plan ansehen
                  </Link>
                </p>
              ) : (
                <ul className="rt-templates">
                  {ROUTINE_TEMPLATES.map((template) => (
                    <li key={template.id}>
                      <button
                        type="button"
                        className="rt-template"
                        disabled={
                          template.schedule.cadence === "hourly" &&
                          !data.allowance.hourly
                        }
                        onClick={() => {
                          setError(null);
                          setNotice(null);
                          setDraft({
                            name: template.name,
                            objective: template.objective,
                            web: template.web,
                            cadence: template.schedule.cadence,
                            time: template.schedule.time,
                            weekday: template.schedule.weekday ?? 5,
                          });
                        }}
                      >
                        <span>
                          <strong>{template.name || "Eigene Routine"}</strong>
                          <span>
                            {template.schedule.cadence === "hourly" &&
                            !data.allowance.hourly
                              ? "Stündliche Routinen gibt es ab dem Plan Pro"
                              : template.hint}
                          </span>
                        </span>
                        <Plus size={16} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        ) : offline ? null : (
          <p role="status">Wird geladen …</p>
        )}
      </div>
    </dialog>
  );
}

function RoutineItem(props: {
  routine: RoutineView;
  botId: string;
  working: boolean;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onEdit: () => void;
  onTry: () => void;
}) {
  const { routine, working } = props;
  const { timeZone } = routine.schedule;
  const last = working
    ? STATUS.running
    : routine.lastStatus && routine.lastStatus !== "running"
      ? `${STATUS[routine.lastStatus]}${
          routine.lastRunAt &&
          (routine.lastStatus === "completed" || routine.lastStatus === "quiet")
            ? `: ${moment(routine.lastRunAt, timeZone)}`
            : ""
        }`
      : null;
  return (
    <li className="rt-item">
      <div className="rt-item-head">
        <strong>{routine.name}</strong>
        <label className="switch">
          <input
            type="checkbox"
            role="switch"
            aria-label={`${routine.name} eingeschaltet`}
            checked={routine.enabled}
            disabled={props.busy}
            onChange={(event) => props.onToggle(event.target.checked)}
          />
        </label>
      </div>
      <p>
        {routine.scheduleLabel}
        {routine.nextRunAt && !working
          ? ` · nächstes Mal ${moment(routine.nextRunAt, timeZone)}`
          : routine.enabled
            ? ""
            : " · ausgeschaltet"}
      </p>
      {last ? <p role={working ? "status" : undefined}>{last}</p> : null}
      <div className="rt-actions">
        {routine.sessionId ? (
          // A full load: the room shows the thread as it is now, also when it
          // is the one that is open.
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() =>
              window.location.assign(
                `/app/agents/${props.botId}?session=${routine.sessionId}`,
              )
            }
          >
            Nachrichten
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={props.busy || working || !routine.enabled}
          onClick={props.onTry}
        >
          Jetzt ausprobieren
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={props.busy}
          onClick={props.onEdit}
        >
          Ändern
        </button>
      </div>
    </li>
  );
}

function RoutineForm(props: {
  draft: Draft;
  hourly: boolean;
  busy: boolean;
  onChange: (draft: Draft) => void;
  onCancel: () => void;
  onSubmit: (event: FormEvent) => void;
  onDelete: () => void;
}) {
  const { draft } = props;
  const set = (change: Partial<Draft>) =>
    props.onChange({ ...draft, ...change });
  return (
    <form
      className="rt-form"
      aria-label={draft.id ? "Routine ändern" : "Neue Routine"}
      onSubmit={props.onSubmit}
    >
      <label className="field">
        <span className="field-label">Name</span>
        <input
          className="input"
          autoFocus
          required
          maxLength={80}
          value={draft.name}
          placeholder="z. B. Morgen-Briefing"
          onChange={(event) => set({ name: event.target.value })}
        />
      </label>
      <label className="field">
        <span className="field-label">Auftrag</span>
        <textarea
          className="textarea"
          required
          rows={6}
          maxLength={2000}
          value={draft.objective}
          placeholder="Was soll dein Bot nachsehen, und was willst du davon wissen?"
          onChange={(event) => set({ objective: event.target.value })}
        />
      </label>
      <div className="rt-when">
        <label className="field">
          <span className="field-label">Rhythmus</span>
          <select
            className="select"
            value={draft.cadence}
            onChange={(event) =>
              set({ cadence: event.target.value as RoutineCadence })
            }
          >
            {CADENCES.map(([id, label]) => (
              <option
                key={id}
                value={id}
                disabled={id === "hourly" && !props.hourly}
              >
                {label}
              </option>
            ))}
          </select>
        </label>
        {draft.cadence === "weekly" ? (
          <label className="field">
            <span className="field-label">Tag</span>
            <select
              className="select"
              value={draft.weekday}
              onChange={(event) => set({ weekday: Number(event.target.value) })}
            >
              {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                <option key={day} value={day}>
                  {WEEKDAYS[day]}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {draft.cadence === "hourly" ? null : (
          <label className="field">
            <span className="field-label">Uhrzeit</span>
            <input
              className="input"
              type="time"
              required
              value={draft.time}
              onChange={(event) => set({ time: event.target.value })}
            />
          </label>
        )}
      </div>
      <p>
        {draft.cadence === "hourly"
          ? `Läuft zwischen ${HOURLY.from} und ${HOURLY.to} Uhr und schreibt nur, wenn es etwas Neues gibt.`
          : "Startet kurz nach dieser Uhrzeit, in deiner Zeitzone."}
      </p>
      <label className="switch rt-web">
        <input
          type="checkbox"
          role="switch"
          checked={draft.web}
          onChange={(event) => set({ web: event.target.checked })}
        />
        <span>Darf im Web nachsehen</span>
      </label>
      <p>
        Liest nur Dienste, die du unter{" "}
        <Link href={"/app/connections" as Route}>Verbindungen</Link> verbunden
        und zum Lesen freigegeben hast.
      </p>
      <div className="rt-actions">
        <button
          type="submit"
          className="btn btn-primary"
          disabled={props.busy || !draft.name.trim() || !draft.objective.trim()}
        >
          {props.busy ? "Wird gespeichert …" : "Speichern"}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={props.busy}
          onClick={props.onCancel}
        >
          Abbrechen
        </button>
        {draft.id ? (
          <button
            type="button"
            className="btn btn-ghost rt-delete"
            disabled={props.busy}
            onClick={props.onDelete}
          >
            Löschen
          </button>
        ) : null}
      </div>
    </form>
  );
}
