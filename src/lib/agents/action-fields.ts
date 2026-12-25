// How an action's input reads on a bot's card. Tools name their fields for
// programs ("to", "start_time"); the person who approves sees what a field
// means. Nothing here changes a value: the card shows the exact input, and
// what is not known keeps its own name.

const LABELS: Record<string, string> = {
  to: "An",
  recipient: "An",
  recipients: "An",
  cc: "Cc",
  bcc: "Bcc",
  from: "Von",
  sender: "Von",
  "reply to": "Antwort an",
  subject: "Betreff",
  text: "Text",
  body: "Text",
  message: "Nachricht",
  content: "Inhalt",
  title: "Titel",
  description: "Beschreibung",
  comment: "Kommentar",
  note: "Notiz",
  notes: "Notizen",
  start: "Beginn",
  "start time": "Beginn",
  "start date": "Beginn",
  end: "Ende",
  "end time": "Ende",
  "end date": "Ende",
  date: "Datum",
  time: "Uhrzeit",
  due: "Fällig am",
  "due date": "Fällig am",
  location: "Ort",
  attendees: "Eingeladen",
  participants: "Eingeladen",
  timezone: "Zeitzone",
  "time zone": "Zeitzone",
  duration: "Dauer",
  folder: "Ordner",
  file: "Datei",
  filename: "Dateiname",
  "file name": "Dateiname",
  path: "Pfad",
  url: "Link",
  link: "Link",
  name: "Name",
  email: "E-Mail",
  phone: "Telefon",
  amount: "Betrag",
  currency: "Währung",
  project: "Projekt",
  task: "Aufgabe",
  goal: "Ziel",
  assignee: "Zuständig",
  priority: "Priorität",
  status: "Status",
  channel: "Kanal",
  labels: "Labels",
  tags: "Schlagwörter",
  query: "Suche",
  question: "Frage",
  language: "Sprache",
  repository: "Repository",
  branch: "Branch",
  "without asking": "Ohne Rückfragen bis zum Pull Request",
  private: "Privat",
  "message id": "Kennung der Nachricht",
  "thread id": "Kennung des Verlaufs",
  "event id": "Kennung des Termins",
  "calendar id": "Kennung des Kalenders",
  "file id": "Kennung der Datei",
  "folder id": "Kennung des Ordners",
  "task id": "Kennung der Aufgabe",
  "project id": "Kennung des Projekts",
  id: "Kennung",
};

const words = (key: string) =>
  key
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/[_\-.\s]+/g, " ")
    .trim()
    .toLowerCase();

/**
 * A label for each field. Two fields that would read the same keep their own
 * names, so the person can tell them apart.
 */
export function fieldLabels(keys: readonly string[]): Record<string, string> {
  const labels = keys.map((key) =>
    Object.hasOwn(LABELS, words(key)) ? LABELS[words(key)]! : key,
  );
  return Object.fromEntries(
    keys.map((key, at) => [
      key,
      labels.filter((label) => label === labels[at]).length > 1
        ? key
        : labels[at]!,
    ]),
  );
}

export type ActionKind = "mail" | "event" | "file" | "other";

/** What an action is about, for its icon. */
export function actionKind(input: Record<string, unknown>): ActionKind {
  const has = new Set(Object.keys(input).map(words));
  const any = (...names: string[]) => names.some((name) => has.has(name));
  if (any("start", "start time", "start date") && !any("path")) return "event";
  if (
    any("to", "recipient", "recipients") &&
    any("subject", "body", "text", "message", "content")
  )
    return "mail";
  if (
    any("path", "file", "filename", "file name") &&
    any("content", "body", "text")
  )
    return "file";
  return "other";
}

const WEEKDAYS = [
  "Sonntag",
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
];
const MONTHS = [
  "Januar",
  "Februar",
  "März",
  "April",
  "Mai",
  "Juni",
  "Juli",
  "August",
  "September",
  "Oktober",
  "November",
  "Dezember",
];

const ISO =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/i;

/**
 * A date as people write it, with its weekday; null for anything else. The
 * time stays as given, with its offset: a silent conversion could hide a
 * wrong one.
 */
export function readableDate(value: string): string | null {
  const match = ISO.exec(value.trim());
  if (!match) return null;
  const [year, month, day] = match.slice(1, 4).map(Number) as [
    number,
    number,
    number,
  ];
  const at = new Date(Date.UTC(year, month - 1, day));
  if (at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) return null;
  const date = `${WEEKDAYS[at.getUTCDay()]}, ${day}. ${MONTHS[month - 1]} ${year}`;
  const [, , , , hour, minute, zone] = match;
  if (hour === undefined) return date;
  if (Number(hour) > 23 || Number(minute) > 59) return null;
  const offset =
    zone === undefined
      ? ""
      : /^z$/i.test(zone)
        ? " (UTC)"
        : ` (UTC${zone.slice(0, 3)}:${zone.slice(-2)})`;
  return `${date}, ${hour}:${minute} Uhr${offset}`;
}
