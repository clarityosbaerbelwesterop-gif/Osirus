"use client";

import {
  CircleCheck,
  CircleStop,
  Hand,
  LoaderCircle,
  MousePointer2,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { useSyncExternalStore } from "react";
import type { LiveState } from "@/lib/live/view";
import { cx } from "../ui/cx";
import type { Screen } from "./screen-state";

// What is happening, in plain words: who is at it, the step of this moment,
// and the steps before it, the latest on top.

export const STATES: Record<LiveState, { label: string; icon: LucideIcon }> = {
  starting: { label: "Computer startet", icon: LoaderCircle },
  acting: { label: "Osirus arbeitet", icon: MousePointer2 },
  waiting: { label: "Wartet auf dich", icon: Hand },
  person: { label: "Du steuerst", icon: UserRound },
  done: { label: "Fertig", icon: CircleCheck },
  ended: { label: "Beendet", icon: CircleStop },
};

export function StateBadge({ state }: { state: LiveState }) {
  const { label, icon: Icon } = STATES[state];
  return (
    <span className="lv-state" data-state={state}>
      <Icon size={14} aria-hidden="true" />
      {label}
    </span>
  );
}

/** One sentence for this moment. */
export function nowSentence({ session, starting, act, frame }: Screen): string {
  switch (session?.state) {
    case "starting":
      return starting ?? "Dein Cloud-Computer wird vorbereitet.";
    case "waiting":
      return session.pending?.type === "approval"
        ? "Osirus braucht deine Freigabe."
        : session.pending?.type === "handover"
          ? "Osirus braucht dich kurz."
          : "Osirus wartet auf deine Antwort.";
    case "person":
      return frame?.field?.secret
        ? "Tipp es selbst ein. Osirus speichert es nicht."
        : "Klick und tippe im Bild. Osirus wartet.";
    case "done":
      return "Die Aufgabe ist erledigt.";
    case "ended":
      return "Diese Sitzung ist zu Ende.";
    default:
      return (
        act?.text ??
        session?.log.findLast((line) => line.by === "osirus")?.text ??
        "Überlegt den ersten Schritt"
      );
  }
}

const EVERY = 5_000;
/** The time, in steps of five seconds; null until the page is alive. */
const useClock = () =>
  useSyncExternalStore(
    (changed) => {
      const timer = setInterval(changed, EVERY);
      return () => clearInterval(timer);
    },
    () => Math.floor(Date.now() / EVERY) * EVERY,
    () => null,
  );

export function leftSentence(endsAt: string | null, now: number | null) {
  if (!endsAt || now === null) return null;
  const seconds = Math.round((new Date(endsAt).getTime() - now) / 1000);
  if (seconds <= 0) return "Zeit ist um";
  return seconds < 90
    ? `noch ${Math.ceil(seconds / 10) * 10} Sekunden`
    : `noch ${Math.round(seconds / 60)} Minuten`;
}

export function Activity({ screen }: { screen: Screen }) {
  const clock = useClock();
  const { session, thinking } = screen;
  if (!session) return null;
  const { state, log } = session;
  const now = nowSentence(screen);
  // The step of this moment stands above, not twice.
  const running = state === "acting" && log.at(-1)?.text === now;
  const earlier = (running ? log.slice(0, -1) : log).toReversed();
  const left = ["done", "ended"].includes(state)
    ? null
    : leftSentence(session.endsAt, clock);
  return (
    <div className="lv-activity">
      <p className="lv-now" role="status" data-state={state}>
        <span className="lv-now-text wrap-anywhere">{now}</span>
        {state === "starting" || (state === "acting" && thinking) ? (
          <span className="lv-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        ) : null}
      </p>
      {earlier.length ? (
        <section className="lv-past" aria-label="Bisherige Schritte">
          <h2 className="overline">Bisher</h2>
          {/* It scrolls, so the keyboard must reach it. */}
          <ol className="lv-log" reversed tabIndex={0}>
            {earlier.map((line, at) => (
              <li
                key={earlier.length - at}
                className={cx(
                  "wrap-anywhere",
                  line.by === "person" && "lv-log-person",
                )}
              >
                {line.text}
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      <p className="lv-meter subtle tabular">
        {session.steps} von {session.maxSteps} Schritten
        {left ? ` · ${left}` : null}
      </p>
    </div>
  );
}
