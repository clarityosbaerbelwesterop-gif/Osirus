import type { HandoverReason, Step } from "./action";
import type { Kind } from "./consequence";
import {
  DEMO_LIMIT_SENTENCES,
  LIMIT_SENTENCES,
  type LimitReached,
} from "./limits";
import { hostOf, type Element } from "./page";
import type { ApprovalCard, EndReason } from "./view";

// What the person reads while Osirus works: one plain German sentence for
// every step, made here from the step itself and never from the model.

const cut = (value: string, max: number) =>
  value.length > max ? value.slice(0, max - 1).trimEnd() + "…" : value;
const quoted = (value: string, max = 60) => `„${cut(value, max)}“`;

/** What the element is called on the page, or "". */
export const nameOf = (element: Element | null) =>
  element
    ? element.text ||
      element.label ||
      (element.editable ? "" : element.value) ||
      ""
    : "";

/** The address without protocol, query and the tail of a long path. */
export function shortAddress(url: string) {
  try {
    const { pathname } = new URL(url);
    return cut(hostOf(url) + (pathname === "/" ? "" : pathname), 60);
  } catch {
    return "";
  }
}

const KEYS: Record<string, string> = {
  Enter: "Drückt die Eingabetaste",
  Tab: "Springt zum nächsten Feld",
  Escape: "Drückt Escape",
  Backspace: "Löscht ein Zeichen",
  ArrowDown: "Geht einen Eintrag nach unten",
  ArrowUp: "Geht einen Eintrag nach oben",
  ArrowLeft: "Geht einen Schritt nach links",
  ArrowRight: "Geht einen Schritt nach rechts",
};

function clickSentence(element: Element | null) {
  const name = nameOf(element);
  if (!element || (!name && !element.acts)) return "Klickt auf die Seite";
  if (element.editable)
    return name ? `Geht in das Feld ${quoted(name)}` : "Geht in ein Feld";
  if (element.type === "checkbox" || element.role === "checkbox")
    return element.on
      ? `Nimmt das Häkchen bei ${quoted(name)} weg`
      : `Setzt das Häkchen bei ${quoted(name)}`;
  if (["radio", "option", "tab"].includes(element.type || element.role))
    return `Wählt ${quoted(name)}`;
  return name ? `Klickt auf ${quoted(name)}` : "Klickt auf ein Symbol";
}

export function stepSentence(step: Step, element: Element | null): string {
  switch (step.action) {
    case "open":
      return `Öffnet ${shortAddress(step.url)}`;
    case "click":
      return clickSentence(element);
    case "type": {
      const name = nameOf(element);
      if (step.enter && element?.form.search)
        return `Sucht nach ${quoted(step.text)}`;
      return name
        ? `Schreibt ${quoted(step.text)} in das Feld ${quoted(name, 40)}`
        : `Schreibt ${quoted(step.text)}`;
    }
    case "select":
      return `Wählt ${quoted(step.option)}`;
    case "key":
      return KEYS[step.key] ?? "Drückt eine Taste";
    case "scroll":
      return step.direction === "down"
        ? "Blättert nach unten"
        : "Blättert nach oben";
    case "back":
      return "Geht eine Seite zurück";
    case "wait":
      return "Wartet auf die Seite";
    case "ask":
      return "Fragt dich etwas";
    case "handover":
      return "Braucht dich kurz";
    case "done":
      return "Ist fertig";
  }
}

const OUTCOMES: Record<Kind, string> = {
  send: "Osirus würde damit etwas abschicken.",
  buy: "Osirus würde damit etwas kaufen oder bezahlen.",
  publish: "Osirus würde damit etwas veröffentlichen.",
  delete: "Osirus würde damit etwas löschen, kündigen oder abmelden.",
  signin: "Osirus würde dich damit anmelden oder ein Konto anlegen.",
  confirm: "Osirus würde damit in deinem Namen zustimmen oder bestätigen.",
  submit: "Osirus würde damit deine Angaben absenden.",
  flagged: "Osirus hält diesen Schritt für wichtig und fragt lieber nach.",
  unknown: "Es ist nicht zu erkennen, was dieser Klick auslöst.",
};

/** The same step as a heading of its approval: "Klick auf „Absenden“". */
export function deedOf(step: Step, element: Element | null): string {
  const name = nameOf(element);
  switch (step.action) {
    case "open":
      return `Adresse öffnen: ${shortAddress(step.url)}`;
    case "click":
      return name
        ? `Klick auf ${quoted(name, 100)}`
        : "Klick auf ein Symbol ohne Beschriftung";
    case "type":
      return name
        ? `${quoted(step.text)} schreiben in ${quoted(name)}`
        : `${quoted(step.text)} schreiben`;
    case "select":
      return name
        ? `${quoted(step.option)} wählen bei ${quoted(name)}`
        : `${quoted(step.option)} wählen`;
    case "key":
      return step.key === "Enter"
        ? name
          ? `Eingabetaste in ${quoted(name)}`
          : "Eingabetaste"
        : stepSentence(step, element);
    default:
      return stepSentence(step, element);
  }
}

export type Why =
  | { kind: Kind }
  /** The page asked something in a window of its own. */
  | { asked: string }
  /** The page wanted to send something that was stopped. */
  | { held: { kind: "form" | "change" | "data"; host: string } };

function outcomeOf(why: Why) {
  if ("kind" in why) return OUTCOMES[why.kind];
  if ("asked" in why) return `Die Seite fragt nach: ${quoted(why.asked, 200)}`;
  return why.held.kind === "change"
    ? "Die Seite wollte dabei etwas ändern oder löschen."
    : "Die Seite wollte dabei Daten verschicken.";
}

export function approvalCard(
  deed: string,
  element: Element | null,
  why: Why,
  page: { url: string; title: string },
): ApprovalCard {
  const host = hostOf(page.url);
  const beside =
    element && element.near !== nameOf(element) ? element.near : "";
  const to = ("held" in why ? why.held.host : "") || element?.form.to || "";
  const recipient = to.split("/")[0].replace(/^www\./, "");
  return {
    deed,
    outcome: outcomeOf(why),
    page: [cut(page.title, 80), host].filter(Boolean).join(" · "),
    beside: beside || null,
    recipient: recipient && recipient !== host ? recipient : null,
    fields: (element?.form.fields ?? [])
      .filter((field) => field.filled)
      .map((field) => ({
        label: field.label || "Feld ohne Namen",
        value: field.secret ? "(eingetragen, wird nicht gezeigt)" : field.value,
      })),
  };
}

export const HANDOVER_SENTENCES: Record<HandoverReason, string> = {
  password:
    "Hier wird ein Passwort gebraucht. Das gibst nur du ein: Übernimm kurz und gib danach zurück.",
  code: "Hier wird ein Code gebraucht, den nur du bekommst. Übernimm kurz und trag ihn ein.",
  captcha:
    "Die Seite prüft, ob ein Mensch da ist. Übernimm kurz und löse die Aufgabe.",
  payment:
    "Hier werden Zahlungsdaten gebraucht. Die gibst nur du ein: Übernimm kurz und gib danach zurück.",
  other: "Hier kommt Osirus nicht allein weiter. Übernimm kurz.",
};

const ENDINGS: Record<Exclude<EndReason, LimitReached>, string> = {
  stopped: "Du hast die Sitzung beendet.",
  quota:
    "Das Budget deines Plans ist gerade aufgebraucht. Es füllt sich wieder auf; mit einem eigenen Schlüssel geht es sofort weiter.",
  idle: "Die Sitzung ist zu Ende, weil eine Weile nichts passiert ist.",
  gone: "Der Cloud-Computer ist nicht mehr da. Starte eine neue Sitzung.",
  failed:
    "Der Cloud-Computer ließ sich gerade nicht starten. Versuch es gleich noch einmal.",
};

export function endSentence(reason: EndReason, demo: boolean) {
  if (reason === "steps" || reason === "time" || reason === "cost")
    return (demo ? DEMO_LIMIT_SENTENCES : LIMIT_SENTENCES)[reason];
  return ENDINGS[reason];
}
