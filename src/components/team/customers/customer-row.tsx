import { Building2, UserRound } from "lucide-react";
import Link from "next/link";
import {
  CUSTOMER_STATE_LABEL,
  KIND_LABEL,
  type CustomerRow as Row,
  type CustomerState,
} from "@/lib/teams/customer-types";
import { euroLabel } from "@/lib/teams/customer-values";
import { Badge } from "../../ui/badge";
import { Person } from "./person";
import { customerHref } from "./views";

export const StateBadge = ({ state }: { state: CustomerState }) => (
  <Badge
    tone={
      state === "customer" ? "success" : state === "lead" ? "accent" : "neutral"
    }
    outline={state === "former"}
  >
    {CUSTOMER_STATE_LABEL[state]}
  </Badge>
);

/** One customer of the list; the whole row opens them. */
export function CustomerRow({
  customer: { id, kind, name, city, state, contact, openDeals, openCents },
  owner,
}: {
  customer: Row;
  /** Who looks after them; null when all of them are the reader's own. */
  owner: { name: string | null } | null;
}) {
  const Icon = kind === "company" ? Building2 : UserRound;
  return (
    <li className="item team-task">
      <span className="team-event-sign tone-muted" aria-hidden="true">
        <Icon size={14} />
      </span>
      <div className="item-body">
        <p className="item-title wrap-anywhere">
          <Link className="team-task-link" href={customerHref(id)}>
            {name}
          </Link>
        </p>
        <p className="item-meta team-task-meta">
          <StateBadge state={state} />
          {kind === "person" ? <span>{KIND_LABEL.person}</span> : null}
          {city ? <span className="wrap-anywhere">{city}</span> : null}
          {contact ? (
            <span className="team-fact wrap-anywhere">
              <UserRound size={13} aria-hidden="true" />
              {contact}
            </span>
          ) : null}
          {openDeals ? (
            <span className="tabular">
              {openDeals === 1
                ? "1 offener Vorgang"
                : `${openDeals} offene Vorgänge`}
              {openCents ? `, ${euroLabel(openCents)}` : ""}
            </span>
          ) : null}
        </p>
      </div>
      {owner ? <Person className="item-side" name={owner.name} /> : null}
    </li>
  );
}
