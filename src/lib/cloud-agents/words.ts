import type { CodingPermission } from "../coding/intent";
import { DEMO_LABEL, DEMO_REPOSITORY, DEMO_TASK } from "../coding/demo-project";
import { CLOUD_AGENT_STATUS, type CloudAgentItem } from "./types";

// The words the Cloud Agents pages put around an agent. No server code here.

/** "acme/shop" for its address on GitHub. */
export function repositoryName(address: string) {
  return address
    .replace(/^https:\/\/github\.com\//i, "")
    .replace(/\/$|\.git$/i, "");
}

/** Whether a goal names this repository by its address on GitHub. */
export function namesRepository(goal: string, name: string) {
  const plain = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // "acme/shop" is neither "acme/shop-api" nor "acme/shop.js".
  return new RegExp(
    `github\\.com/${plain}(?![\\w-]|\\.(?!git\\b)\\w)`,
    "i",
  ).test(goal);
}

/** Where it works: its own computer, the demo project or a repository. */
export function placeLabel(repository: string | null) {
  if (!repository) return "Eigener Computer";
  return repository === DEMO_REPOSITORY
    ? DEMO_LABEL
    : repositoryName(repository);
}

export function pullRequestLabel(address: string) {
  const number = /\/pull\/(\d+)/.exec(address)?.[1];
  return number ? `Pull Request #${number}` : "Pull Request";
}

/** A running clock: "4:07", "1:04:07". */
export function clock(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const two = (value: number) => String(value).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${minutes}:${two(seconds % 60)}`
    : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}`;
}

/** How long it worked, once it is over. */
export function workedFor(ms: number) {
  const minutes = Math.round(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "unter 1 Min.";
  if (minutes < 60) return `${minutes} Min.`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} Std.${rest ? ` ${rest} Min.` : ""}`;
}

/** "Freitag, 14:20 Uhr", for everyone the same, whatever server or browser. */
export function dayAndTime(iso: string) {
  const at = new Date(iso);
  const timeZone = "Europe/Berlin";
  const day = at.toLocaleDateString("de-DE", { weekday: "long", timeZone });
  const time = at.toLocaleTimeString("de-DE", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  });
  return `${day}, ${time} Uhr`;
}

export function fileSize(bytes: number) {
  if (bytes < 1_000) return bytes === 1 ? "1 Byte" : `${bytes} Bytes`;
  const [value, unit] =
    bytes < 999_500 ? [bytes / 1_000, "KB"] : [bytes / 1_000_000, "MB"];
  return `${value.toLocaleString("de-DE", { maximumFractionDigits: value < 10 ? 1 : 0 })} ${unit}`;
}

/** What each position of the permission switch means where the agent works. */
export function permissionHint(
  permission: CodingPermission,
  repository: string | null,
) {
  const github = repository !== null && repository !== DEMO_REPOSITORY;
  switch (permission) {
    case "ask":
      return github
        ? "Fragt vor jeder Änderung, jedem Befehl und bevor etwas zu GitHub geht. Er wartet dann auf dich."
        : "Fragt vor jeder Datei und jedem Befehl. Er wartet dann auf dich.";
    case "accept-edits":
      return github
        ? "Ändert Dateien ohne Rückfrage. Vor Befehlen, Löschen und GitHub fragt er."
        : "Schreibt Dateien ohne Rückfrage. Vor Befehlen und Löschen fragt er.";
    case "autonomous":
      return github
        ? "Arbeitet ohne Rückfragen durch und öffnet am Ende einen Pull Request auf einem neuen Branch, nie direkt auf dem Branch, den du wählst."
        : repository === DEMO_REPOSITORY
          ? "Arbeitet ohne Rückfragen durch und zeigt dir am Ende die Änderungen."
          : "Arbeitet ohne Rückfragen auf seinem eigenen Computer durch und legt dir das Ergebnis hin.";
  }
}

/** One line on what is going on with it, for the list. */
export function statusLine({
  status,
  activity,
}: Pick<CloudAgentItem, "status" | "activity">) {
  switch (status) {
    case "starting":
      return "Bekommt gerade seinen Computer.";
    case "working":
      return activity ?? "Arbeitet.";
    case "waiting":
      return activity
        ? `Als Nächstes: ${activity}`
        : "Wartet auf deine Entscheidung.";
    case "paused":
      return "Steht still, bis du ihn fortsetzt.";
    case "stopping":
      return "Hört nach dem laufenden Schritt auf.";
    case "stopped":
      return activity ? `Zuletzt: ${activity}` : "Wurde gestoppt.";
    case "done":
      return activity ?? "Die Aufgabe ist erledigt.";
    case "failed":
      return (
        activity ?? "Der Start hat nicht geklappt. Versuch es noch einmal."
      );
  }
}

/** What changed since the last look, for those who do not see the list move. */
export function news(before: CloudAgentItem[], after: CloudAgentItem[]) {
  const known = new Map(before.map((agent) => [agent.id, agent.status]));
  return after
    .filter((agent) => {
      const was = known.get(agent.id);
      return was !== undefined && was !== agent.status;
    })
    .map((agent) => `${agent.title}: ${CLOUD_AGENT_STATUS[agent.status].label}`)
    .join(". ");
}

/** For somebody who has no cloud agent yet: three goals that work at once. */
export const EXAMPLE_GOALS: ReadonlyArray<{
  label: string;
  goal: string;
  repository: string | null;
}> = [
  {
    label: "Anbieter vergleichen",
    goal: "Vergleiche fünf Passwortmanager für kleine Teams: Preis pro Person, Serverstandort und Testzeitraum. Lege die Tabelle als CSV-Datei ab und fass das Ergebnis mit Quellen zusammen.",
    repository: null,
  },
  {
    label: "Zahlen auswerten",
    goal: "Erzeuge eine Beispieldatei mit 500 Bestellungen, werte Umsatz und Rückgaben nach Monaten aus und lege mir die Auswertung als Tabelle und als Diagramm (SVG) ab.",
    repository: null,
  },
  {
    label: "Einen Fehler beheben",
    goal: DEMO_TASK,
    repository: DEMO_REPOSITORY,
  },
];
