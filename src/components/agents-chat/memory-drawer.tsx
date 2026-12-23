"use client";

import { Brain, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { MEMORY_LIMITS, type Memory } from "@/lib/agents/memories";

// What a bot knows about its person: the note they wrote by hand, and below
// it the facts the bot kept. Everything goes through /api/agents/{id}/memories;
// the note is saved where it always was, in /api/agents/{id}/projects.

type Data = {
  note: string;
  memories: Memory[];
  remembering: boolean;
  /** Whether this person's bots keep facts at all. */
  offered: boolean;
};

const NOT_SAVED = "Nicht gespeichert. Bitte versuche es erneut.";
const NO_CONNECTION =
  "Verbindung unterbrochen. Prüfe den Stand vor einem neuen Versuch.";

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("de-DE", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

export function MemoryDrawer(props: {
  botId: string;
  botName: string;
  onClose: () => void;
}) {
  const { botId, botName } = props;
  const drawer = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<Data | null>(null);
  const [note, setNote] = useState("");
  const [draft, setDraft] = useState<{ id: string; fact: string } | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const url = `/api/agents/${botId}/memories`;

  useEffect(() => {
    const element = drawer.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const load = useCallback(
    async (first: boolean, signal?: AbortSignal) => {
      try {
        const response = await fetch(url, { cache: "no-store", signal });
        if (!response.ok) throw new Error();
        const next = (await response.json()) as Data;
        setData(next);
        // Later reads leave alone what the person is writing.
        if (first) setNote(next.note);
        setOffline(false);
      } catch {
        if (!signal?.aborted) setOffline(true);
      }
    },
    [url],
  );
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => void load(true, controller.signal), 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [load]);

  /** One request; true when it worked. Says why when it did not. */
  const change = async (
    path: string,
    method: "POST" | "PATCH" | "DELETE",
    body: unknown,
    done: string,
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
        setError(answer?.message ?? NOT_SAVED);
        return false;
      }
      await load(false);
      setNotice(done);
      return true;
    } catch {
      setError(NO_CONNECTION);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveFact = async (event: FormEvent) => {
    event.preventDefault();
    if (
      draft &&
      (await change(
        `${url}/${draft.id}`,
        "PATCH",
        { fact: draft.fact },
        "Gespeichert.",
      ))
    )
      setDraft(null);
  };

  const facts = data?.memories ?? [];
  return (
    <dialog
      className="bc-drawer"
      ref={drawer}
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
      aria-label={`Was ${botName} sich merkt`}
    >
      <header className="bc-head">
        <Brain size={16} aria-hidden="true" />
        <p className="bc-title">Was {botName} sich merkt</p>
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
        {offline ? (
          <p role="alert" className="form-error">
            Das Gedächtnis ist gerade nicht erreichbar.{" "}
            <button
              type="button"
              className="bc-link"
              onClick={() => void load(!data)}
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
        {data ? (
          <>
            <section className="mem-note">
              <label className="field-label" htmlFor="mem-note">
                Deine Notiz für {botName}
              </label>
              <textarea
                id="mem-note"
                className="textarea"
                value={note}
                rows={3}
                maxLength={4000}
                placeholder="Zum Beispiel: Schreib mir immer in Euro und per Du."
                aria-describedby="mem-note-hint"
                onChange={(event) => setNote(event.target.value)}
              />
              <p id="mem-note-hint">
                Gilt in jedem Gespräch und geht allem vor, was {botName} sich
                selbst merkt.
              </p>
              <div className="rt-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={busy || note.trim() === data.note}
                  onClick={() =>
                    void change(
                      `/api/agents/${botId}/projects`,
                      "POST",
                      { action: "note", note },
                      note.trim() ? "Notiz gespeichert." : "Notiz gelöscht.",
                    )
                  }
                >
                  Notiz speichern
                </button>
              </div>
            </section>
            {data.offered || facts.length ? (
              <section className="mem-facts" aria-labelledby="mem-facts-title">
                <h3 id="mem-facts-title">Aus euren Gesprächen</h3>
                {data.offered ? (
                  <>
                    <label className="switch">
                      <input
                        type="checkbox"
                        role="switch"
                        checked={data.remembering}
                        disabled={busy}
                        onChange={(event) => {
                          const remembering = event.target.checked;
                          void change(
                            url,
                            "PATCH",
                            { remembering },
                            remembering
                              ? `${botName} merkt sich ab jetzt wieder Neues.`
                              : `${botName} merkt sich nichts Neues mehr.`,
                          );
                        }}
                      />
                      <span>Neues merken</span>
                    </label>
                    <p>
                      {data.remembering
                        ? `${botName} merkt sich Vorlieben, Personen und Projekte, von denen du erzählst. Zugangsdaten, Zahlungsdaten und Angaben etwa zu Gesundheit oder Religion bleiben draußen.`
                        : `${botName} merkt sich nichts Neues. Was hier steht, nutzt ${botName} weiter, bis du es löschst.`}
                    </p>
                  </>
                ) : null}
                {facts.length ? (
                  <ul className="rt-list" aria-label="Gemerkt">
                    {facts.map((memory) => (
                      <li key={memory.id} className="rt-item">
                        {draft?.id === memory.id ? (
                          <form className="mem-edit" onSubmit={saveFact}>
                            <textarea
                              className="textarea"
                              aria-label="Erinnerung ändern"
                              value={draft.fact}
                              rows={2}
                              maxLength={MEMORY_LIMITS.chars}
                              required
                              autoFocus
                              onChange={(event) =>
                                setDraft({
                                  id: memory.id,
                                  fact: event.target.value,
                                })
                              }
                            />
                            <div className="rt-actions">
                              <button
                                type="submit"
                                className="btn btn-primary btn-sm"
                                disabled={busy || !draft.fact.trim()}
                              >
                                Speichern
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() => {
                                  setDraft(null);
                                  setError(null);
                                }}
                              >
                                Abbrechen
                              </button>
                            </div>
                          </form>
                        ) : (
                          <>
                            <span className="mem-fact">{memory.fact}</span>
                            <p>Gemerkt am {day(memory.createdAt)}</p>
                            <div className="rt-actions">
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                aria-label={`Bearbeiten: ${memory.fact}`}
                                disabled={busy}
                                onClick={() => {
                                  setError(null);
                                  setNotice(null);
                                  setDraft({
                                    id: memory.id,
                                    fact: memory.fact,
                                  });
                                }}
                              >
                                Bearbeiten
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-sm"
                                aria-label={`Löschen: ${memory.fact}`}
                                disabled={busy}
                                onClick={() =>
                                  void change(
                                    `${url}/${memory.id}`,
                                    "DELETE",
                                    null,
                                    "Gelöscht.",
                                  )
                                }
                              >
                                Löschen
                              </button>
                            </div>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>Noch nichts gemerkt.</p>
                )}
                {facts.length ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm rt-delete"
                    disabled={busy}
                    onClick={() => {
                      if (
                        window.confirm(
                          `Alles vergessen, was ${botName} sich gemerkt hat? Deine Notiz und eure Gespräche bleiben.`,
                        )
                      )
                        void change(
                          url,
                          "DELETE",
                          null,
                          `${botName} hat alles vergessen.`,
                        );
                    }}
                  >
                    Alles vergessen
                  </button>
                ) : null}
              </section>
            ) : null}
          </>
        ) : offline ? null : (
          <p role="status">Wird geladen …</p>
        )}
      </div>
    </dialog>
  );
}
