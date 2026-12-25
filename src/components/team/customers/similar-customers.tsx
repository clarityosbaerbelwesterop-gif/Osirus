"use client";

import { ExternalLink, Info } from "lucide-react";
import {
  SIMILAR_LABEL,
  type SimilarCustomer,
} from "@/lib/teams/customer-types";
import { singleLine } from "@/lib/teams/plain-text";
import { useAnswer } from "./use-answer";
import { customerHref } from "./views";

/**
 * "Is this one there already?", asked while somebody types. It names whom it
 * found and why, and never keeps anybody from adding the customer.
 */
export function SimilarCustomers(typed: {
  name: string;
  website: string;
  email: string;
}) {
  const worthAsking =
    singleLine(typed.name).length > 2 || typed.website || typed.email;
  const { answer } = useAnswer<{ similar: SimilarCustomer[] }>(
    "/api/teams/customers/similar",
    worthAsking ? typed : null,
  );
  const found = answer?.similar ?? [];
  return (
    <div role="status">
      {found.length ? (
        <div className="notice notice-info">
          <Info size={16} aria-hidden="true" />
          <div className="customer-similar">
            <p>Gibt es diesen Kunden schon?</p>
            <ul>
              {found.map((one) => (
                <li key={one.id} className="wrap-anywhere">
                  <a href={customerHref(one.id)} target="_blank">
                    {one.name}
                    <ExternalLink size={12} aria-hidden="true" />
                    <span className="sr-only"> (öffnet einen neuen Tab)</span>
                  </a>
                  {one.city ? `, ${one.city}` : ""}
                  <span className="subtle"> · {SIMILAR_LABEL[one.why]}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </div>
  );
}
