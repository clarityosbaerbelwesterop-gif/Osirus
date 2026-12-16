"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

// Speaking with a bot in the browser: dictation (SpeechRecognition) and
// reading answers aloud (speechSynthesis). Recognition is the browser's own
// speech service (Chrome sends the audio to Google, Safari to Apple or the
// device); Osirus receives only the recognised text and records no audio.
// The voice room explains which browser capability is missing.

type RecognitionResult = { transcript: string };
type RecognitionEvent = {
  resultIndex: number;
  results: ArrayLike<ArrayLike<RecognitionResult> & { isFinal: boolean }>;
};
type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: RecognitionEvent) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
};
type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const scope = window as unknown as {
    SpeechRecognition?: RecognitionCtor;
    webkitSpeechRecognition?: RecognitionCtor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

const subscribeNever = () => () => undefined;
const canDictate = () => recognitionCtor() !== null;
const canSpeak = () =>
  typeof window !== "undefined" &&
  Boolean(window.speechSynthesis) &&
  typeof SpeechSynthesisUtterance !== "undefined";
const onServer = () => false;

/** Markdown to plain speech: no symbols, no code blocks, no links. */
export function speechText(markdown: string) {
  return markdown
    .replace(/```[\s\S]*?```/g, " Codeblock. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[(\d+)\]/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>|]+/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .trim()
    .slice(0, 4000);
}

export function useVoice(onText: (text: string, final: boolean) => void) {
  const dictation = useSyncExternalStore(subscribeNever, canDictate, onServer);
  const speech = useSyncExternalStore(subscribeNever, canSpeak, onServer);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recognition = useRef<Recognition | null>(null);
  const currentSpeech = useRef<SpeechSynthesisUtterance | null>(null);
  const onTextRef = useRef(onText);
  useEffect(() => {
    onTextRef.current = onText;
  }, [onText]);

  const stopListening = useCallback(() => {
    const rec = recognition.current;
    recognition.current = null;
    setListening(false);
    rec?.stop();
  }, []);

  const hush = useCallback(() => {
    if (!currentSpeech.current) return;
    currentSpeech.current = null;
    window.speechSynthesis?.cancel();
    setSpeaking(false);
  }, []);

  // A single utterance per gesture. Late results after hang-up and duplicate
  // final transcripts must never start another turn.
  const listen = useCallback(() => {
    const Ctor = recognitionCtor();
    if (!Ctor || recognition.current) return;
    hush();
    setError(null);
    const failed = () => {
      recognition.current = null;
      setListening(false);
      setError(
        "Ich konnte dich nicht hören. Prüfe, ob dein Browser das Mikrofon nutzen darf.",
      );
    };
    try {
      const rec = new Ctor();
      rec.lang = document.documentElement.lang || "de-DE";
      rec.interimResults = true;
      rec.continuous = false;
      rec.onresult = (event) => {
        if (recognition.current !== rec) return;
        const results = Array.from(event.results);
        const text = results
          .map((result) => result[0]?.transcript ?? "")
          .join(" ")
          .trim();
        const final =
          results.length > 0 && results.every((result) => result.isFinal);
        if (final) stopListening();
        onTextRef.current(text, final);
      };
      rec.onend = () => {
        if (recognition.current !== rec) return;
        recognition.current = null;
        setListening(false);
      };
      rec.onerror = () => {
        if (recognition.current === rec) failed();
      };
      recognition.current = rec;
      setListening(true);
      rec.start();
    } catch {
      failed();
    }
  }, [hush, stopListening]);

  const speak = useCallback(
    (markdown: string) => {
      if (!canSpeak()) return;
      const text = speechText(markdown);
      if (!text) return;
      hush();
      const utterance = new SpeechSynthesisUtterance(text);
      currentSpeech.current = utterance;
      utterance.lang = document.documentElement.lang || "de-DE";
      utterance.onstart = () => {
        if (currentSpeech.current === utterance) setSpeaking(true);
      };
      const finish = (failed: boolean) => {
        if (currentSpeech.current !== utterance) return;
        currentSpeech.current = null;
        setSpeaking(false);
        if (failed)
          setError(
            "Dein Browser konnte die Antwort nicht vorlesen. Du kannst sie im Chat lesen.",
          );
      };
      utterance.onend = () => finish(false);
      utterance.onerror = () => finish(true);
      try {
        window.speechSynthesis.speak(utterance);
      } catch {
        finish(true);
      }
    },
    [hush],
  );

  const endCall = useCallback(() => {
    stopListening();
    hush();
    setError(null);
  }, [hush, stopListening]);
  useEffect(
    () => () => {
      endCall();
    },
    [endCall],
  );

  return {
    dictation,
    speech,
    listening,
    speaking,
    error,
    listen,
    stopListening,
    endCall,
    speak,
    hush,
  };
}
