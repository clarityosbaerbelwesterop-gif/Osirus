"use client";
import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";

type Frame = { image: string; url: string; manual: boolean };
export function Desktop({
  id,
  approved,
  grant,
}: {
  id: string;
  approved: boolean;
  grant: (allowed: boolean) => void;
}) {
  const [frame, setFrame] = useState<Frame | null>(null);
  const [address, setAddress] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const poll = useRef<AbortController | null>(null);
  const send = useCallback(
    async (action: string, params: Record<string, unknown> = {}) => {
      const silent = action === "frame";
      if (lock.current || (silent && poll.current)) return;
      poll.current?.abort();
      const controller = new AbortController();
      if (silent) poll.current = controller;
      else {
        lock.current = true;
        setBusy(true);
      }
      try {
        const response = await fetch("/api/agents/" + id + "/desktop", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, ...params }),
          signal: controller.signal,
        });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok)
          throw Error(data.message ?? "Browser nicht verfügbar.");
        setFrame(data.image ? data : null);
        setError("");
        if (action === "text") setText("");
        if (action === "stop") setAddress("");
      } catch (e) {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "Verbindung unterbrochen.");
      } finally {
        if (silent) {
          if (poll.current === controller) poll.current = null;
        } else {
          lock.current = false;
          setBusy(false);
        }
      }
    },
    [id],
  );
  useEffect(() => {
    const update = () => {
      if (!document.hidden) void send("frame");
    };
    update();
    const timer = setInterval(update, 2000);
    return () => {
      clearInterval(timer);
      poll.current?.abort();
      poll.current = null;
    };
  }, [send]);
  return (
    <div className="bc-body desk-board">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (address.trim())
            void send("open", {
              url: /^https?:\/\//i.test(address.trim())
                ? address.trim()
                : "https://" + address.trim(),
            });
        }}
      >
        <input
          aria-label="Webadresse"
          inputMode="url"
          placeholder="https://…"
          maxLength={2048}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
        <button className="btn btn-primary" disabled={busy || !address.trim()}>
          Öffnen
        </button>
      </form>
      {error ? <p role="alert">{error}</p> : null}
      {busy ? <p role="status">Browser arbeitet …</p> : null}
      {frame ? (
        <>
          <p>
            {frame.manual ? "Du steuerst" : "Live-Ansicht"} · {frame.url}
          </p>
          <button
            type="button"
            className="desk-screen"
            aria-label="In die Webseite klicken"
            disabled={!frame.manual || busy}
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              void send("click", {
                x: Math.min(
                  1023,
                  Math.max(
                    0,
                    Math.floor((1024 * (e.clientX - box.left)) / box.width),
                  ),
                ),
                y: Math.min(
                  639,
                  Math.max(
                    0,
                    Math.floor((640 * (e.clientY - box.top)) / box.height),
                  ),
                ),
              });
            }}
          >
            <Image
              unoptimized
              width={1024}
              height={640}
              alt="Aktuelle Webseite"
              src={"data:image/jpeg;base64," + frame.image}
            />
          </button>
          {frame.manual ? (
            <>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (text) void send("text", { text });
                }}
              >
                <input
                  autoComplete="off"
                  disabled={busy}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="Zuerst ein Feld im Browser anklicken"
                  aria-label="Tastatureingabe"
                  maxLength={1000}
                />
                <button className="btn btn-secondary" disabled={busy || !text}>
                  Eingeben
                </button>
              </form>
              <div className="desk-buttons">
                {["Enter", "Tab", "Backspace", "Escape"].map((key) => (
                  <button
                    key={key}
                    className="btn btn-secondary"
                    disabled={busy}
                    onClick={() => void send("key", { key })}
                  >
                    {key}
                  </button>
                ))}
                <button
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => void send("scroll", { delta: -480 })}
                >
                  Hoch
                </button>
                <button
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => void send("scroll", { delta: 480 })}
                >
                  Runter
                </button>
                <button
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => void send("back")}
                >
                  Zurück
                </button>
              </div>
            </>
          ) : (
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={() => {
                if (
                  confirm(
                    "Du steuerst die Seite jetzt selbst. Klicks und Eingaben können Daten senden und Käufe auslösen. Keine Passwörter oder Zahlungsdaten eingeben. Übernehmen?",
                  )
                )
                  void send("takeover", { confirm: true });
              }}
            >
              Steuerung übernehmen
            </button>
          )}
        </>
      ) : (
        <p>
          Öffne eine öffentliche Webseite oder verfolge hier, wie dein Bot im
          Browser arbeitet.
        </p>
      )}
      {frame || error ? (
        <button
          className="bc-link"
          disabled={busy}
          onClick={() => void send("stop")}
        >
          Browser beenden
        </button>
      ) : null}
      <p>
        Die Ansicht aktualisiert sich alle zwei Sekunden. Wenn du eine Adresse
        öffnest oder übernimmst, bleibt der Bot bis zum Beenden ausgesperrt. Die
        Sitzung endet nach zehn Minuten.
      </p>
      <h3>Internetzugriff für den Bot</h3>
      <p>
        Ohne Freigabe erreicht sein Terminal nur Paketquellen. Die Freigabe gilt
        für den nächsten Chatbeitrag und erlaubt auch das Senden von Daten.
      </p>
      <button
        className="btn btn-secondary"
        aria-pressed={approved}
        onClick={() => {
          if (
            approved ||
            confirm(
              "Dem Bot für die nächste Nachricht Internetzugriff über Browser und Terminal erlauben? Er kann dabei Dateien übertragen und externe Dienste aufrufen.",
            )
          )
            grant(!approved);
        }}
      >
        {approved ? "Freigabe zurücknehmen" : "Einmal freigeben"}
      </button>
    </div>
  );
}
