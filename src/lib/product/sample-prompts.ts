// Prompts Osirus itself wrote: the tour's example question and the chips on
// an empty Agents chat. One place, because the server shares the answers
// to them across workspaces (answer cache, migration 036): they are the
// same for everyone and carry no personal data.

export const SAMPLE_ASK =
  "Erkläre mir den Zinseszins an einem Beispiel: 10.000 € über 10 Jahre mit 5 % Zinsen.";

export const SAMPLE_TASK =
  "Recherchiere die drei wichtigsten Trends bei KI-Agenten in diesem Jahr und fasse sie mit Quellen auf einer Seite zusammen.";

export const CHAT_SUGGESTIONS = [
  "Erkläre mir ein Konzept so, dass ich es in 5 Minuten verstehe",
  "Schreibe eine präzise E-Mail an einen Kunden",
  "Vergleiche zwei Technologien als Tabelle",
  "Prüfe meinen Code auf Fehler",
] as const;

/**
 * Answers that may be shared across workspaces: exactly these texts, as
 * the first message of a plain Agents chat (no bot, no files, no web).
 * The research task is not here: its answer depends on today's web.
 */
const SHARED = new Set<string>([SAMPLE_ASK, ...CHAT_SUGGESTIONS]);

export function isSharedAnswerPrompt(message: string) {
  return SHARED.has(message.trim());
}
