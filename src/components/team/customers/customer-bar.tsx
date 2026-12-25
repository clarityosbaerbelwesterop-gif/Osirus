import type { Route } from "next";
import Link from "next/link";
import { customersHref, dealsHref } from "./views";

/** Above both lists: customers or deals, and whose. */
export function CustomerBar({
  part,
  mine,
  to,
  counts,
}: {
  part: "customers" | "deals";
  mine: boolean;
  /** The same list for everyone, or for oneself. */
  to: (mine: boolean) => string;
  counts?: { all: number; mine: number };
}) {
  return (
    <div className="team-tasks-bar">
      <nav className="team-switch" aria-label="Kunden und Vorgänge">
        <Choice
          to={customersHref({ mine, state: null })}
          on={part === "customers"}
        >
          Kunden
        </Choice>
        <Choice to={dealsHref(mine)} on={part === "deals"}>
          Vorgänge
        </Choice>
      </nav>
      <nav
        className="team-switch"
        aria-label={part === "customers" ? "Wessen Kunden" : "Wessen Vorgänge"}
      >
        <Choice to={to(false)} on={!mine} count={counts?.all}>
          Alle
        </Choice>
        <Choice to={to(true)} on={mine} count={counts?.mine}>
          Meine
        </Choice>
      </nav>
    </div>
  );
}

const Choice = ({
  to,
  on,
  count,
  children,
}: {
  to: string;
  on: boolean;
  count?: number;
  children: string;
}) => (
  <Link
    href={to as Route}
    // The lists stay where they are; only what they show changes.
    scroll={false}
    aria-current={on ? "page" : undefined}
  >
    {children}
    {count === undefined ? null : (
      <span className="team-count tabular">
        {count.toLocaleString("de-DE")}
      </span>
    )}
  </Link>
);
