import {
  CUSTOMER_STATE_LABEL,
  historyText,
  isClosed,
  KIND_LABEL,
  PHASE_LABEL,
  type CustomerKind,
  type CustomerView,
  type DealView,
  type HistoryEntry,
} from "./customer-types";
import { euroLabel } from "./customer-values";
import { cut, lastThatFit } from "./prompt-text";
import { nameOf } from "./task-types";
import { longDate } from "./words";

// How the AI is told about a customer, in the two places where it is: when it
// stands in for somebody's task (cover-prompt.ts) and when it helps on the
// customer's page (customer-help-prompt.ts). Always as material between the
// marks of a prompt, and never with an e-mail address or a phone number: it
// reaches nobody, so it has no use for them.

/** 24. Dezember 2026, for a calendar day. */
export const dayText = (day: string) => longDate(`${day}T12:00:00Z`);

export const customerText = ({
  name,
  kind,
  state,
}: Pick<CustomerView, "name" | "kind" | "state">) =>
  `${name} (${KIND_LABEL[kind]}, Stand: ${CUSTOMER_STATE_LABEL[state]})`;

export type DealFacts = Pick<
  DealView,
  "title" | "phase" | "phaseSince" | "lostReason" | "amountCents" | "expectedOn"
>;

/** Empfang: Angebot seit 10. Dezember 2026, 12.450,50 €, Abschluss … */
export function dealText(deal: DealFacts) {
  const settled = isClosed(deal.phase);
  return [
    `${deal.title}: ${PHASE_LABEL[deal.phase]} ${settled ? "am" : "seit"} ${longDate(deal.phaseSince)}`,
    deal.amountCents === null ? "ohne Betrag" : euroLabel(deal.amountCents),
    deal.expectedOn && !settled
      ? `Abschluss erwartet am ${dayText(deal.expectedOn)}`
      : "",
    deal.lostReason ? `Grund: ${deal.lostReason}` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/** The history in the words of the page, from the latest entries that fit. */
export const entriesText = (
  latestFirst: readonly HistoryEntry[],
  kind: CustomerKind,
  most: { chars: number; entryChars: number },
) =>
  lastThatFit(
    [...latestFirst].reverse().map((entry) => {
      const line = `${dayText(entry.happenedOn)}: ${nameOf(entry.actor)} ${historyText(entry, kind)}`;
      return entry.body
        ? `${line}:\n${cut(entry.body, most.entryChars)}`
        : line;
    }),
    most.chars,
  ).join("\n");
