"use client";

import { useState } from "react";
import type { AbsenceView, Cover } from "@/lib/teams/task-types";
import type { MemberView } from "@/lib/teams/types";
import { dayAfter, today } from "@/lib/teams/words";
import { Button } from "../ui/button";
import { Field } from "../ui/field";
import { teamRequest } from "./request";
import { useRefresh } from "./use-refresh";

const CHOICES: { cover: Cover; label: string; hint: string }[] = [
  {
    cover: "report",
    label: "Die KI arbeitet an meinen Aufgaben",
    hint: "Sie nimmt sich jede offene Aufgabe einmal vor und hinterlässt dort einen Bericht: was sie vorbereitet hat, was offen ist und was als Nächstes ansteht.",
  },
  {
    cover: "handover",
    label: "Die KI bereitet vor, jemand übernimmt",
    hint: "Jede offene Aufgabe bekommt einen Bericht und geht dann an die Person, die du wählst.",
  },
  {
    cover: "none",
    label: "Niemand vertritt mich",
    hint: "Deine Aufgaben warten, bis du zurück bist.",
  },
];

/** Say until when one is away, and what happens to one's tasks meanwhile. */
export function AwayForm({
  me,
  members,
  absences,
  onDone,
}: {
  me: string;
  members: MemberView[];
  absences: AbsenceView[];
  onDone: () => void;
}) {
  const running = absences.find((one) => one.userId === me);
  // Whoever is away themselves takes nothing over.
  const colleagues = members.filter(
    (one) =>
      one.userId !== me &&
      one.seated &&
      !absences.some((absence) => absence.userId === one.userId),
  );
  const { refreshing, refresh } = useRefresh();
  const [until, setUntil] = useState(running?.until ?? "");
  const [cover, setCover] = useState<Cover>(running?.cover ?? "report");
  const [colleagueId, setColleagueId] = useState(
    colleagues.find((one) => one.userId === running?.coverId)?.userId ?? "",
  );
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = sending || refreshing;

  const save = async () => {
    if (!until) return setError("Wähle, bis wann du weg bist.");
    if (cover === "handover" && !colleagueId)
      return setError("Wähle, wer deine Aufgaben übernimmt.");
    setSending(true);
    setError(null);
    const answer = await teamRequest("/api/teams/absence", "POST", {
      until,
      cover,
      colleagueId: cover === "handover" ? colleagueId : null,
    });
    setSending(false);
    if (!answer.ok) return setError(answer.message);
    refresh(onDone);
  };

  return (
    <form
      className="team-form"
      aria-label="Abwesenheit"
      // A day out of range is refused in our words, not the browser's.
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Field label="Abwesend bis einschließlich">
        {(props) => (
          <input
            {...props}
            className="input team-date"
            type="date"
            autoFocus
            value={until}
            min={today()}
            max={dayAfter(today(), 366)}
            onChange={(event) => setUntil(event.target.value)}
          />
        )}
      </Field>
      <fieldset className="fieldset">
        <legend className="field-label">
          Was passiert mit deinen Aufgaben?
        </legend>
        {CHOICES.map((choice) => (
          <label key={choice.cover} className="check">
            <input
              type="radio"
              name="cover"
              value={choice.cover}
              checked={cover === choice.cover}
              onChange={() => setCover(choice.cover)}
            />
            <span>
              {choice.label}
              <span className="field-hint team-choice-hint">{choice.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {cover === "handover" ? (
        <Field
          label="Wer übernimmt?"
          hint={
            colleagues.length
              ? undefined
              : "Gerade ist niemand da, der übernehmen kann: Dafür braucht es ein Mitglied mit Platz, das nicht selbst abwesend ist."
          }
        >
          {(props) => (
            <select
              {...props}
              className="select"
              value={colleagueId}
              onChange={(event) => setColleagueId(event.target.value)}
            >
              <option value="">Bitte wählen</option>
              {colleagues.map((one) => (
                <option key={one.userId} value={one.userId}>
                  {one.name}
                </option>
              ))}
            </select>
          )}
        </Field>
      ) : null}
      {cover === "none" ? null : (
        <p className="field-hint">
          Die KI bereitet nur vor: Sie verschickt nichts und sagt nichts zu. Sie
          arbeitet mit deinem Kontingent oder mit deinem eigenen API-Schlüssel,
          wenn du einen hinterlegt hast.
        </p>
      )}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="row row-wrap">
        <Button type="submit" variant="primary" size="sm" disabled={busy}>
          {running ? "Speichern" : "Abwesend melden"}
        </Button>
        <Button size="sm" disabled={busy} onClick={onDone}>
          Abbrechen
        </Button>
      </div>
    </form>
  );
}
