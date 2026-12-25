"use client";

import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { forgetInvitation } from "@/lib/teams/invite-cookie";
import {
  JOIN_MESSAGE,
  ROLE_LABEL,
  type InvitationPreview,
} from "@/lib/teams/types";
import { Button } from "../ui/button";
import { teamRequest } from "./request";

/** An invitation on the table: which team, from whom, and the choice. */
export function AcceptInvitation({
  code,
  preview,
}: {
  code: string;
  preview: InvitationPreview;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // It has arrived: nothing has to wait in the browser any more.
  useEffect(() => forgetInvitation(), []);

  const { outcome } = preview;
  const open = outcome === "open" || outcome === "joined";
  const join = async () => {
    setBusy(true);
    setError(null);
    const answer = await teamRequest("/api/teams/join", "POST", { code });
    if (!answer.ok) {
      setBusy(false);
      return setError(answer.message);
    }
    router.replace("/app/team" as Route);
    router.refresh();
  };

  return (
    <section
      className="card settings-group team-invitation"
      aria-labelledby="invitation-heading"
    >
      <h2 id="invitation-heading">
        {preview.teamName
          ? `Einladung in das Team „${preview.teamName}“`
          : "Einladung"}
      </h2>
      {open ? (
        <>
          <p>
            {preview.invitedBy
              ? `${preview.invitedBy} lädt dich ein.`
              : "Du bist eingeladen."}
            {preview.role
              ? ` Du kommst als „${ROLE_LABEL[preview.role]}“ dazu.`
              : ""}
          </p>
          <p className="subtle">
            Dein Team sieht deinen Namen, deine Funktion, was du an Aufgaben
            einträgst und ob du abwesend bist, Leitung und Verwaltung auch deine
            E-Mail-Adresse. Deine Chats, Bots, Projekte und Verbindungen sieht
            niemand; sie bleiben, wie sie sind.
          </p>
        </>
      ) : (
        <p>{JOIN_MESSAGE[outcome]}</p>
      )}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="row row-wrap">
        {open ? (
          <Button variant="primary" disabled={busy} onClick={() => void join()}>
            {busy ? "Tritt bei…" : "Beitreten"}
          </Button>
        ) : null}
        <Link className="btn btn-secondary" href={"/app/team" as Route} replace>
          {open ? "Nicht beitreten" : "Schließen"}
        </Link>
      </div>
    </section>
  );
}
