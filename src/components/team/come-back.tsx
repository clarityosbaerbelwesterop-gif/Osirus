"use client";

import { useState } from "react";
import { Button } from "../ui/button";
import { teamRequest } from "./request";
import { useRefresh } from "./use-refresh";

/** One press that ends an absence, or that says its reports are read. */
function AbsenceButton({
  method,
  body,
  children,
}: {
  method: "DELETE" | "PATCH";
  body?: unknown;
  children: string;
}) {
  const { refreshing, refresh } = useRefresh();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    setBusy(true);
    setError(null);
    const answer = await teamRequest("/api/teams/absence", method, body);
    setBusy(false);
    if (!answer.ok) return setError(answer.message);
    refresh();
  };
  return (
    <>
      <Button
        size="sm"
        disabled={busy || refreshing}
        onClick={() => void send()}
      >
        {children}
      </Button>
      {error ? (
        <span className="field-error" role="alert">
          {error}
        </span>
      ) : null}
    </>
  );
}

export const ComeBack = () => (
  <AbsenceButton method="DELETE">Ich bin wieder da</AbsenceButton>
);

export const MarkRead = () => (
  <AbsenceButton method="PATCH" body={{ seen: true }}>
    Gelesen
  </AbsenceButton>
);
