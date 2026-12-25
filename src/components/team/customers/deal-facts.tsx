import { isClosed, type DealView } from "@/lib/teams/customer-types";
import { dayLabel, today } from "@/lib/teams/words";

/** "1. Februar" stays on one line, however narrow the card is. */
const dayOf = (day: string, now: Date) =>
  dayLabel(day, now).replace(". ", ".\u00a0");

/** When a deal should be settled, or when and how it was. */
export function DealDay({ deal, now }: { deal: DealView; now: Date }) {
  const { phase, phaseSince, lostReason, expectedOn } = deal;
  if (isClosed(phase)) {
    const day = dayOf(today(new Date(phaseSince)), now);
    return (
      <span className="wrap-anywhere">
        {phase === "won"
          ? `Gewonnen am ${day}`
          : `Verloren am ${day}: ${lostReason}`}
      </span>
    );
  }
  if (!expectedOn) return null;
  const day = dayOf(expectedOn, now);
  return expectedOn < today(now) ? (
    <span className="tone-warning">Abschluss war am {day} erwartet</span>
  ) : (
    <span>Abschluss erwartet am {day}</span>
  );
}
