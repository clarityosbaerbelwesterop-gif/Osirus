"use client";

import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { TeamPlan } from "@/lib/billing/team-plans";
import { Button } from "../ui/button";
import { Field } from "../ui/field";
import { teamRequest } from "./request";

/** Name the team; its seats are booked on the page that follows. */
export function CreateTeamForm({ plan }: { plan?: TeamPlan | null }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (name.trim().length < 2)
      return setError("Gib deinem Team einen Namen mit mindestens 2 Zeichen.");
    setBusy(true);
    setError(null);
    const answer = await teamRequest("/api/teams", "POST", { name });
    if (!answer.ok) {
      setBusy(false);
      return setError(answer.message);
    }
    router.push(`/app/team/plan${plan ? `?plan=${plan}` : ""}` as Route);
    router.refresh();
  };

  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Field
        label="Name des Teams"
        hint="Zum Beispiel der Name deiner Firma. Du kannst ihn später ändern."
        error={error}
      >
        {(props) => (
          <input
            {...props}
            className="input"
            value={name}
            maxLength={80}
            autoComplete="organization"
            onChange={(event) => setName(event.target.value)}
          />
        )}
      </Field>
      <div>
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Wird angelegt…" : "Team anlegen"}
        </Button>
      </div>
    </form>
  );
}
