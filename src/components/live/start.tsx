"use client";

import { BookOpen, Clock, CloudSun, ShieldCheck, Tag } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import type { CSSProperties } from "react";
import { Badge } from "../ui/badge";
import { Box, type Voice } from "./box";

/** What this person may do here, decided by the server. */
export type LiveAccess = {
  demo: boolean;
  steps: number;
  minutes: number;
  /** The demo is used: when the next one can start, "Freitag, 14:30". */
  again: string | null;
  /** The person has saved a key of their own provider. */
  ownKey: boolean;
};

// Tasks whose pages answer a browser in the cloud (tried on a real machine,
// 2026-12-25). Some sites turn such a browser away, the big train and
// marketplace sites among them: an example must not end there.
const IDEAS = [
  {
    icon: CloudSun,
    label: "Wetter ansehen",
    goal: "Wie wird das Wetter am Wochenende in Leipzig?",
  },
  {
    icon: Tag,
    label: "Preise vergleichen",
    goal: "Vergleiche die Preise von drei Schreibtischlampen unter 50 Euro",
  },
  {
    icon: Clock,
    label: "Öffnungszeiten",
    goal: "Wann haben die Bücherhallen in Hamburg am Samstag geöffnet?",
  },
  {
    icon: BookOpen,
    label: "Etwas nachschlagen",
    goal: "Schlag nach, wann der Eiffelturm gebaut wurde und wie hoch er heute ist",
  },
];

export function Start({
  access,
  goal,
  voice,
  busy,
  notice,
  onGoal,
  onStart,
}: {
  access: LiveAccess;
  goal: string;
  voice: Voice;
  busy: boolean;
  notice: string | null;
  onGoal: (goal: string) => void;
  onStart: () => void;
}) {
  const used = access.demo && access.again !== null;
  return (
    <div className="ac-scroll">
      <section className="ac-hero">
        <div className="ac-hero-mark" aria-hidden="true" />
        <h1 className="ac-hero-title">Was soll am Computer erledigt werden?</h1>
        <p className="ac-hero-sub lv-hero-sub">
          Osirus bedient vor deinen Augen einen Browser in der Cloud. Du greifst
          ein, wann du willst.
        </p>
        <Box
          value={goal}
          label="Aufgabe"
          placeholder="Sag oder schreib, was Osirus tun soll"
          send="Starten"
          voice={voice}
          disabled={busy || used}
          onChange={onGoal}
          onSend={onStart}
        />
        {notice ? (
          <p className="notice notice-warning lv-notice" role="alert">
            {notice}
          </p>
        ) : null}
        {goal || used ? null : (
          <div className="ac-suggestions">
            {IDEAS.map(({ icon: Icon, label, goal: idea }, at) => (
              <button
                key={label}
                type="button"
                className="ac-chip"
                style={{ "--d": `${at * 40}ms` } as CSSProperties}
                title={idea}
                onClick={() => onGoal(idea)}
              >
                <Icon size={16} aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>
        )}
        <p className="lv-promise">
          <ShieldCheck size={16} aria-hidden="true" />
          Bevor etwas abgeschickt, gekauft, veröffentlicht oder gelöscht wird,
          fragt Osirus dich.
        </p>
        {access.demo ? (
          <div className="lv-demo">
            <Badge tone="accent">Demo</Badge>
            <p>
              {access.again
                ? `Deine nächste Demo von Osirus Live geht ab ${access.again} Uhr. `
                : `Osirus Live zum Ausprobieren: eine Sitzung in 24 Stunden, bis zu ${access.steps} Schritte in ${access.minutes} Minuten. `}
              In den bezahlten Plänen startest du, sooft du willst.{" "}
              <Link href={"/app/settings#plan-heading" as Route}>
                Pläne ansehen
              </Link>
            </p>
          </div>
        ) : (
          <p className="lv-own subtle">
            {access.ownKey ? (
              "Dein eigener Schlüssel kommt zuerst. Was über ihn läuft, zählt nicht zum Budget deines Plans."
            ) : (
              <>
                Mit einem eigenen Schlüssel zählt Osirus Live nicht zum Budget
                deines Plans.{" "}
                <Link href={"/app/settings/keys" as Route}>
                  Schlüssel hinterlegen
                </Link>
              </>
            )}
          </p>
        )}
      </section>
    </div>
  );
}
