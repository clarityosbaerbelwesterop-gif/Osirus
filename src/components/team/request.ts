// What the team's forms ask of the server, and the sentence a person reads
// when it says no.

const GENERAL: Record<string, string> = {
  unauthorized: "Bitte melde dich erneut an.",
  invalid_origin: "Lade die Seite neu und versuch es noch einmal.",
  invalid_request: "Prüfe deine Eingabe.",
  payload_too_large: "Das ist zu lang. Kürze den Text etwas.",
  rate_limited: "Das waren viele Versuche auf einmal. Warte kurz.",
};

export type TeamAnswer<T> =
  { ok: true; body: T } | { ok: false; error: string; message: string };

/** Ask a team route. The route's own sentence wins over a general one. */
export async function teamRequest<T = Record<string, unknown>>(
  path: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  body?: unknown,
  options: Pick<RequestInit, "keepalive" | "signal"> = {},
): Promise<TeamAnswer<T>> {
  const response = await fetch(path, {
    ...options,
    method,
    headers:
      body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null);
  if (!response)
    return {
      ok: false,
      error: "offline",
      message:
        "Keine Verbindung. Prüfe dein Internet und versuch es noch einmal.",
    };
  const answer = (await response.json().catch(() => null)) as {
    error?: string;
    message?: string;
  } | null;
  // Every team route answers with something: without it the line broke.
  if (response.ok && answer) return { ok: true, body: answer as T };
  const error = answer?.error ?? "unknown";
  return {
    ok: false,
    error,
    message:
      answer?.message ??
      GENERAL[error] ??
      "Das hat gerade nicht geklappt. Versuch es noch einmal.",
  };
}
