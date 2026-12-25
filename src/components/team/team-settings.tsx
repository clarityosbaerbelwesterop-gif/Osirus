"use client";

import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { Field } from "../ui/field";
import { teamRequest } from "./request";

/** Rename the team (admins). */
export function TeamName({ name: current }: { name: string }) {
  const router = useRouter();
  const [name, setName] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const save = async () => {
    if (name.trim().length < 2)
      return setError("Der Name braucht mindestens 2 Zeichen.");
    setBusy(true);
    setError(null);
    setSaved(false);
    const answer = await teamRequest("/api/teams", "PATCH", { name });
    setBusy(false);
    if (!answer.ok) return setError(answer.message);
    setSaved(true);
    router.refresh();
  };
  return (
    <form
      className="team-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Field label="Name des Teams" error={error}>
        {(props) => (
          <input
            {...props}
            className="input"
            value={name}
            maxLength={80}
            autoComplete="organization"
            onChange={(event) => {
              setName(event.target.value);
              setSaved(false);
            }}
          />
        )}
      </Field>
      <div className="row">
        <Button type="submit" disabled={busy || name.trim() === current}>
          Umbenennen
        </Button>
        <span className="subtle" role="status">
          {saved ? "Gespeichert." : ""}
        </span>
      </div>
    </form>
  );
}

/** End the team (the lead, once no subscription runs any more). */
export function DissolveTeam({ name }: { name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dissolve = async () => {
    setBusy(true);
    setError(null);
    const answer = await teamRequest("/api/teams", "DELETE");
    setBusy(false);
    if (!answer.ok) return setError(answer.message);
    router.replace("/app/team" as Route);
    router.refresh();
  };
  return (
    <div className="stack">
      <div>
        <ConfirmDialog
          trigger={
            <button
              type="button"
              className="btn btn-danger-quiet"
              disabled={busy}
            >
              Team auflösen
            </button>
          }
          title={`„${name}“ auflösen?`}
          description="Alles, was im Team liegt, wird gelöscht: Mitgliedschaften, Einladungen, die Aufgaben mit ihrem Verlauf und allen Berichten und die Kunden mit Kontakten, Vorgängen und Verlauf. Das lässt sich nicht rückgängig machen. Deine Kunden kannst du vorher unter „Kunden“ als Datei laden. Die eigenen Chats, Bots und Projekte aller Mitglieder bleiben."
          confirmLabel="Endgültig auflösen"
          onConfirm={() => void dissolve()}
        />
      </div>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
