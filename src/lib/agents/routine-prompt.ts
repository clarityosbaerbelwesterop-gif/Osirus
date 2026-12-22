// What a bot is told when its routine is due. No server imports.

import type { BotToolRequest } from "./bot-tool-plan";
import type { RoutineSchedule } from "./routine-schedule";

type Moment = {
  now: Date;
  schedule: Pick<RoutineSchedule, "timeZone">;
  lastRunAt: Date | null;
};

function clock(at: Date, timeZone: string) {
  return new Intl.DateTimeFormat("de-DE", {
    timeZone,
    dateStyle: "full",
    timeStyle: "short",
  }).format(at);
}

function momentText({ now, schedule, lastRunAt }: Moment) {
  return [
    `Jetzt ist ${clock(now, schedule.timeZone)} Uhr (${schedule.timeZone}).`,
    lastRunAt
      ? `Zuletzt lief die Routine am ${clock(lastRunAt, schedule.timeZone)} Uhr.`
      : "Die Routine läuft zum ersten Mal.",
  ].join(" ");
}

/** The task for choosing tools. */
export function planningTask(input: { objective: string } & Moment) {
  return [
    input.objective,
    "",
    momentText(input),
    "Das ist eine Routine: Die Person ist gerade nicht da und kann nichts nachreichen. Wenn der Auftrag mehrere Dienste braucht, lies sie alle gleich in der ersten Runde.",
  ].join("\n");
}

/** The bot's whole reply when an hourly run found nothing to tell. */
export const NOTHING_NEW = "NICHTS_NEUES";

export function saidNothingNew(text: string) {
  return /^[\s"'*_`„“.]*NICHTS[_ ]NEUES[\s"'*_`„“.!]*$/i.test(text);
}

/** The task for writing the message. */
export function routineTask(
  input: {
    name: string;
    objective: string;
    actions: ReadonlyArray<
      Pick<BotToolRequest, "label" | "reason" | "arguments">
    >;
    /** The bot's last message from this routine. */
    previous: string | null;
    /** An hourly run may stay silent. */
    maySkip: boolean;
  } & Moment,
) {
  return [
    `Deine Routine „${input.name}“ ist fällig. Du meldest dich von selbst; die Person hat gerade nichts geschrieben.`,
    momentText(input),
    `Auftrag der Person:\n${input.objective}`,
    "Schreib jetzt die eine Nachricht, die sie lesen soll. Beginne mit dem Wichtigsten, halte dich kurz, keine Einleitung über dich oder die Routine und keine Frage, ob du noch helfen sollst. Nenne nur, was du wirklich gelesen hast. Fehlt dir für den Auftrag ein Dienst oder ist einer nicht erreichbar, sag das in einem Satz; verbinden kann sie ihn unter „Verbindungen“.",
    input.actions.length
      ? [
          "Das hast du vorbereitet. Es steht als Karte unter deiner Nachricht und ist NICHT ausgeführt; die Person gibt es dort frei. Sag kurz, was bereitliegt:",
          ...input.actions.map(
            (action) =>
              `- ${action.label}: ${action.reason} ${JSON.stringify(action.arguments).slice(0, 600)}`,
          ),
        ].join("\n")
      : "",
    input.previous
      ? `Deine letzte Nachricht aus dieser Routine, damit du dich nicht wiederholst:\n${input.previous.slice(0, 1_500)}`
      : "",
    input.maySkip
      ? `Ist seit dem letzten Lauf nichts dazugekommen, was die Person wissen muss, antworte nur mit: ${NOTHING_NEW}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

const QUESTION_CHARS = 600;

/**
 * The task as the question the routine's message answers, for the chat: the
 * conversation reads as question and answer to the model, and after a card
 * is decided the bot answers this same question again.
 */
export function routineQuestion(routine: unknown) {
  const row = (routine ?? {}) as { name?: unknown; objective?: unknown };
  if (typeof row.name !== "string") return null;
  const objective = typeof row.objective === "string" ? row.objective : "";
  return `Routine „${row.name}“: ${objective}`.slice(0, QUESTION_CHARS).trim();
}
