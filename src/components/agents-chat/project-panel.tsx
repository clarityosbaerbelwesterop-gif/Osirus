"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DocumentRow } from "@/lib/agents/projects";

type Desk = {
  note: string;
  bots: { id: string; name: string }[];
  documents: DocumentRow[];
  checkpoint: string | null;
};
const labels = {
  working: "In Arbeit",
  review: "Prüfung läuft",
  done: "Geprüft",
  unchecked: "Ohne Prüfung",
  failed: "Unterbrochen",
};
export function ProjectPanel({
  id,
  name,
  reset,
}: {
  id: string;
  name: string;
  reset: () => void;
}) {
  const [data, setData] = useState<Desk | null>(null),
    [note, setNote] = useState(""),
    [goal, setGoal] = useState(""),
    [folder, setFolder] = useState("Allgemein"),
    [source, setSource] = useState(""),
    [agent, setAgent] = useState(id);
  const [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [offline, setOffline] = useState(false);
  const form = useRef<HTMLTextAreaElement>(null);
  const version = useRef(0);
  const url = (bot: string) => "/api/agents/" + bot + "/projects";
  const refresh = useCallback(
    async (initial = false, signal?: AbortSignal) => {
      const ticket = ++version.current;
      try {
        const res = await fetch(url(id), { cache: "no-store", signal });
        if (!res.ok) throw new Error();
        const next: Desk = await res.json();
        if (version.current !== ticket) return;
        if (initial) setNote(next.note);
        setData(next);
        setOffline(false);
      } catch {
        if (!signal?.aborted && version.current === ticket) setOffline(true);
      }
    },
    [id],
  );
  const finished =
    data?.documents.filter((d) => !["working", "review"].includes(d.state)) ??
    [];
  const active = data?.documents.some(
    (d) => d.state === "working" || d.state === "review",
  );
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => void refresh(true, controller.signal), 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [refresh]);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 5000);
    return () => clearInterval(timer);
  }, [active, refresh]);
  async function write(
    action: string,
    params: Record<string, unknown>,
    success: string,
    bot = id,
  ) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(url(bot), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...params }),
      });
      if (!response.ok) {
        setMessage(
          (await response.json()).message ??
            "Nicht gespeichert. Bitte versuche es erneut.",
        );
        return;
      }
      setMessage(success);
      if (action === "task") {
        setGoal("");
        setSource("");
      }
      if (action === "restore") reset();
      await refresh();
    } catch {
      setMessage(
        "Verbindung unterbrochen. Prüfe den Stand vor einem neuen Versuch.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="bc-body desk-panel">
      {offline ? (
        <p role="alert">Projekte sind gerade nicht erreichbar.</p>
      ) : null}
      <button
        className="bc-link"
        onClick={() => void refresh(!data)}
        disabled={busy}
      >
        Aktualisieren
      </button>
      {message ? <p role="status">{message}</p> : null}
      {data ? (
        <>
          <section>
            <h3>Gedächtnis</h3>
            <label>
              Notiz für {name}
              <textarea
                value={note}
                rows={2}
                placeholder="Was soll sich dein Bot merken?"
                maxLength={4000}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
            <p>
              Diese Notiz bleibt für deine Gespräche und Aufträge mit {name}{" "}
              gespeichert. Zum Löschen leer speichern.
            </p>
            <button
              disabled={busy || data.note === note}
              className="btn btn-secondary"
              onClick={() => void write("note", { note }, "Notiz gespeichert.")}
            >
              Notiz speichern
            </button>
          </section>
          <section>
            <h3>Neuer Auftrag</h3>
            <label>
              Projektordner
              <input
                value={folder}
                list="desk-folders"
                maxLength={64}
                onChange={(e) => setFolder(e.target.value)}
              />
            </label>
            <datalist id="desk-folders">
              {[...new Set(data.documents.map((d) => d.folder))].map((f) => (
                <option value={f} key={f} />
              ))}
            </datalist>
            <label>
              Bearbeiten lassen von
              <select value={agent} onChange={(e) => setAgent(e.target.value)}>
                {data.bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            {source ? (
              <p>
                Vorlage · {data.documents.find((d) => d.id === source)?.goal}{" "}
                <button className="bc-link" onClick={() => setSource("")}>
                  Entfernen
                </button>
              </p>
            ) : null}
            <label>
              Auftrag
              <textarea
                ref={form}
                rows={3}
                value={goal}
                placeholder="Erstelle einen Bericht …"
                maxLength={4000}
                onChange={(e) => setGoal(e.target.value)}
              />
            </label>
            <p>
              Dein Bot schreibt und prüft den Text, auch wenn du die Seite
              schließt. Beides zählt zu deinem Limit. Das Ergebnis findest du
              hier und den Hinweis im Posteingang.
            </p>
            <button
              disabled={busy || active || !goal.trim() || !folder.trim()}
              className="btn btn-primary"
              onClick={() =>
                void write(
                  "task",
                  {
                    goal,
                    folder,
                    sourceId: source || undefined,
                    id: crypto.randomUUID(),
                  },
                  "Dein Auftrag läuft.",
                  agent,
                )
              }
            >
              {active ? "Auftrag läuft …" : "Im Hintergrund starten"}
            </button>
          </section>
          <section>
            <h3>Projektordner</h3>
            {finished.length ? (
              <p>
                {finished.filter((d) => d.state === "done").length} von{" "}
                {finished.length} abgeschlossenen Aufträgen mit Prüfung ·{" "}
                {finished.filter((d) => d.state === "unchecked").length} ohne
                Prüfung · {finished.filter((d) => d.state === "failed").length}{" "}
                unterbrochen
              </p>
            ) : null}
            <p>
              Die letzten 50 Aufträge deiner Bots. Nur ausgewählte Vorlagen
              werden weitergegeben.
            </p>
            {[...new Set(data.documents.map((d) => d.folder))].map((f) => (
              <div key={f}>
                <h4>{f}</h4>
                {data.documents
                  .filter((d) => d.folder === f)
                  .map((d) => (
                    <details key={d.id}>
                      <summary>
                        {labels[d.state]} ·{" "}
                        {data.bots.find((b) => b.id === d.agent_id)?.name ??
                          "Bot"}{" "}
                        · {d.goal.slice(0, 86)}
                      </summary>
                      <p>{d.goal}</p>
                      {d.result ? (
                        <>
                          <pre>{d.result}</pre>
                          <a
                            className="bc-link"
                            download={"Ergebnis-" + d.id.slice(0, 8) + ".md"}
                            href={
                              "data:text/markdown;charset=utf-8," +
                              encodeURIComponent(d.result)
                            }
                          >
                            Text herunterladen
                          </a>
                        </>
                      ) : null}
                      {d.review ? (
                        <>
                          <h4>Automatische Prüfung</h4>
                          <pre>{d.review}</pre>
                        </>
                      ) : null}
                      {!["working", "review"].includes(d.state) ? (
                        <div className="desk-buttons">
                          <button
                            className="btn btn-secondary"
                            onClick={() => {
                              setFolder(f);
                              setSource(d.result ? d.id : "");
                              setGoal(d.result ? "" : d.goal);
                              form.current?.focus();
                            }}
                          >
                            {d.result
                              ? "Als Vorlage weitergeben"
                              : "Erneut vorbereiten"}
                          </button>
                          <button
                            className="bc-link"
                            disabled={busy}
                            onClick={() => {
                              if (
                                confirm(
                                  "Diesen Auftrag und sein Ergebnis löschen?",
                                )
                              )
                                void write(
                                  "remove",
                                  { id: d.id },
                                  "Auftrag gelöscht.",
                                );
                            }}
                          >
                            Löschen
                          </button>
                        </div>
                      ) : null}
                    </details>
                  ))}
              </div>
            ))}
          </section>
          <section>
            <h3>Gespeicherte Dateien</h3>
            <p>
              Du kannst den zuletzt gesicherten Arbeitsordner sieben Tage lang
              als Wiederherstellungspunkt behalten. Laufende Programme sind
              nicht enthalten.
            </p>
            <button
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => {
                if (!data.checkpoint || confirm("Bisherigen Stand ersetzen?"))
                  void write("checkpoint", {}, "Stand gesichert.");
              }}
            >
              Stand sichern
            </button>
            {data.checkpoint ? (
              <button
                className="bc-link"
                disabled={busy}
                onClick={() => {
                  if (
                    confirm(
                      "Computer beenden und gespeicherte Dateien austauschen? Ungesicherte Änderungen gehen verloren. Der letzte gesicherte Ordner bleibt zum Zurückwechseln erhalten.",
                    )
                  )
                    void write(
                      "restore",
                      { confirm: true },
                      "Dateien wiederhergestellt.",
                    );
                }}
              >
                Stand vom {new Date(data.checkpoint).toLocaleString("de-DE")}{" "}
                wiederherstellen
              </button>
            ) : null}
          </section>
        </>
      ) : !offline ? (
        <p>Projekte werden geladen …</p>
      ) : null}
    </div>
  );
}
