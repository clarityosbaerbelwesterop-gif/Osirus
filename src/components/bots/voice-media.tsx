"use client";
import { useEffect, useRef, useState } from "react";

/** Tracks stay on the device. Only the frame explicitly sent is uploaded. */
export function VoiceMedia({
  busy,
  send,
}: {
  busy: boolean;
  send: (id: string, question: string) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const generation = useRef(0);
  const [active, setActive] = useState(false),
    [waiting, setWaiting] = useState(false),
    [error, setError] = useState("");
  const [question, setQuestion] = useState("");
  const end = () => {
    generation.current++;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
    setActive(false);
    setWaiting(false);
  };
  useEffect(
    () => () => {
      generation.current++;
      stream.current?.getTracks().forEach((t) => t.stop());
    },
    [],
  );
  async function start(camera: boolean) {
    end();
    setError("");
    setWaiting(true);
    const current = generation.current;
    try {
      const feed = await (camera
        ? navigator.mediaDevices.getUserMedia({ video: true, audio: false })
        : navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: false,
          }));
      if (generation.current !== current || !video.current) {
        feed.getTracks().forEach((t) => t.stop());
        return;
      }
      stream.current = feed;
      feed.getVideoTracks()[0].onended = () => {
        if (current === generation.current) end();
      };
      video.current.srcObject = feed;
      setActive(true);
      await video.current.play();
    } catch {
      if (current === generation.current) {
        end();
        setError("Keine Vorschau. Prüfe die Freigabe im Browser.");
      }
    } finally {
      if (current === generation.current) setWaiting(false);
    }
  }
  async function capture() {
    const source = video.current;
    if (!source?.videoWidth || waiting || busy) return;
    const current = generation.current;
    setWaiting(true);
    setError("");
    try {
      const canvas = document.createElement("canvas");
      const scale = Math.min(
        1,
        1440 / Math.max(source.videoWidth, source.videoHeight),
      );
      canvas.width = Math.round(source.videoWidth * scale);
      canvas.height = Math.round(source.videoHeight * scale);
      canvas
        .getContext("2d")!
        .drawImage(source, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.88),
      );
      if (!blob || current !== generation.current) return;
      const data = new FormData();
      data.append("file", blob, "Momentaufnahme.jpg");
      const response = await fetch("/api/attachments", {
        method: "POST",
        body: data,
      });
      const result = await response.json();
      if (!response.ok || result.attachment?.status !== "parsed")
        throw new Error();
      if (generation.current === current)
        send(
          result.attachment.id,
          question.trim() || "Was siehst du auf diesem Bild?",
        );
    } catch {
      if (generation.current === current)
        setError("Ich konnte das Bild nicht lesen. Versuche es erneut.");
    } finally {
      if (generation.current === current) setWaiting(false);
    }
  }
  return (
    <div className="voice-media">
      <video
        hidden={!active}
        playsInline
        muted
        ref={video}
        aria-label="Lokale Vorschau"
      />
      {!active ? (
        <div className="voice-controls">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={waiting}
            onClick={() => void start(true)}
          >
            Kamera
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={waiting}
            onClick={() => void start(false)}
          >
            Bildschirm
          </button>
        </div>
      ) : (
        <>
          <p>Nur dieses Bild wird beim Senden als Anhang gespeichert.</p>
          <input
            className="input"
            placeholder="Frage zum Bild"
            aria-label="Frage zum Bild"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={1000}
          />
          <div className="voice-controls">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || waiting}
              onClick={() => void capture()}
            >
              {waiting ? "Bild wird gelesen …" : "Bild senden"}
            </button>
            <button type="button" className="btn btn-secondary" onClick={end}>
              Vorschau beenden
            </button>
          </div>
        </>
      )}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
