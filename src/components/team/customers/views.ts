import type { Route } from "next";
import {
  CUSTOMER_STATES,
  type CustomerState,
} from "@/lib/teams/customer-types";

// Which customers and deals a page shows, as its address names it.

export type CustomerListView = { mine: boolean; state: CustomerState | null };

const STATE_WORD: Record<CustomerState, string> = {
  lead: "interessent",
  customer: "kunde",
  former: "ehemalig",
};

type Query = Record<string, string | string[] | undefined>;

/** The view an address names; anything unknown is the whole team's. */
export const customerView = (query: Query): CustomerListView => ({
  mine: query.wer === "meine",
  state:
    CUSTOMER_STATES.find((state) => STATE_WORD[state] === query.stand) ?? null,
});

const address = (path: string, words: (string | false)[]) => {
  const query = words.filter(Boolean).join("&");
  return (query ? `${path}?${query}` : path) as Route;
};

export const customersHref = ({ mine, state }: CustomerListView) =>
  address("/app/team/customers", [
    mine && "wer=meine",
    state !== null && `stand=${STATE_WORD[state]}`,
  ]);

export const FILES_HREF = "/app/team/customers/files" as Route;

export const dealsHref = (mine: boolean) =>
  address("/app/team/customers/deals", [mine && "wer=meine"]);

export const customerHref = (id: string, dealId?: string) =>
  `/app/team/customers/${id}${dealId ? `#vorgang-${dealId}` : ""}` as Route;
