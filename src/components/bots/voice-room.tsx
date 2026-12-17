"use client";
import { VoiceMedia } from "./voice-media";
import { Mic, PhoneOff, Square } from "lucide-react";
import { useEffect, useRef } from "react";
import { BotOrb, type OrbState } from "./bot-orb";
import type { useVoice } from "./use-voice";

export function VoiceRoom({
  bot,
  name,
  role,
  voice,
  interrupt,
  state,
  busy,
  transcript,
  notice,
  sendImage,
  onClose,
}: {
  bot: string;
  name: string;
  role: string | null;
  interrupt: () => void;
  voice: ReturnType<typeof useVoice>;
  state: OrbState;
  busy: boolean;
  transcript: string;
  notice?: string | null;
  sendImage: (id: string, question: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const unsupported = !voice.dictation
    ? "Dein Browser unterstützt keine Spracherkennung. Du kannst im Chat schreiben."
    : !voice.speech
      ? "Dein Browser kann Antworten nicht vorlesen. Du kannst im Chat schreiben."
      : null;
  const stop = voice.listening
    ? voice.stopListening
    : voice.speaking
      ? voice.hush
      : null;
  return (
    <dialog
      className="voice-room"
      ref={ref}
      aria-label={`Gespräch mit ${name}`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="voice-body">
        <header>
          <h2>{name}</h2>
          {role ? <p>{role}</p> : null}
        </header>
        <BotOrb seed={bot} state={state} size={204} />
        <div className="voice-status">
          <p role="status">
            {unsupported ??
              voice.error ??
              notice ??
              (voice.listening
                ? "Ich höre zu."
                : voice.speaking
                  ? "Ich lese vor."
                  : busy
                    ? "Ich antworte …"
                    : "Tippe auf Sprechen, um etwas zu sagen.")}
          </p>
          {transcript ? <p className="voice-transcript">{transcript}</p> : null}
        </div>
        <div className="voice-controls">
          {!unsupported ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={
                voice.listening
                  ? () => {
                      voice.follow(false);
                      voice.stopListening();
                    }
                  : () => {
                      if (busy) interrupt();
                      voice.listen();
                    }
              }
              disabled={busy && !stop}
            >
              {stop ? (
                <Square size={18} aria-hidden="true" />
              ) : (
                <Mic size={18} aria-hidden="true" />
              )}
              {voice.listening
                ? "Abbrechen"
                : voice.speaking
                  ? "Unterbrechen"
                  : "Sprechen"}
            </button>
          ) : null}
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            <PhoneOff size={18} aria-hidden="true" />
            Auflegen
          </button>
        </div>
        {!unsupported ? (
          <>
            <div className="voice-options">
              <label>
                <input
                  type="checkbox"
                  checked={voice.continuous}
                  onChange={(e) => voice.follow(e.target.checked)}
                />{" "}
                Automatisch weiter zuhören
              </label>
              <select
                className="input"
                aria-label="Stimme für diesen Bot"
                value={voice.voiceId}
                onChange={(e) => voice.choose(e.target.value)}
              >
                <option value="">Standardstimme</option>
                {voice.voices.map((v, i) => (
                  <option key={i} value={v.voiceURI}>
                    {v.name} ({v.lang})
                  </option>
                ))}
              </select>
            </div>

            <p className="voice-note">
              Dein Browser erkennt deine Sprache. Sobald du fertig gesprochen
              hast, sendet Osirus den Text.
            </p>
          </>
        ) : null}
        <VoiceMedia busy={busy || voice.listening} send={sendImage} />
      </div>
    </dialog>
  );
}
