"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { CustomerCursor, CustomerRow } from "@/lib/teams/customer-types";
import { singleLine } from "@/lib/teams/plain-text";
import { teamRequest } from "../request";
import { useAnswer } from "./use-answer";
import type { CustomerListView } from "./views";

export type CustomerPage = {
  customers: CustomerRow[];
  next: CustomerCursor | null;
};

const SEARCH = "/api/teams/customers/search";

/**
 * The words of the search. They stay in the address behind the "#", so that
 * coming back from a customer finds the same list; that part of an address
 * never leaves the browser, and names of customers must not.
 */
function useSearchText() {
  const kept = useSyncExternalStore(
    () => () => {},
    () => new URLSearchParams(window.location.hash.slice(1)).get("q") ?? "",
    () => "",
  );
  const [typed, setTyped] = useState<string | null>(null);
  useEffect(() => {
    if (typed === null) return;
    const timer = setTimeout(() => {
      const { pathname, search } = window.location;
      window.history.replaceState(null, "", pathname + search + hashOf(typed));
    }, 250);
    return () => clearTimeout(timer);
  }, [typed]);
  return [typed ?? kept, setTyped] as const;
}

export const hashOf = (text: string) =>
  singleLine(text) ? `#q=${encodeURIComponent(singleLine(text))}` : "";

/** The list as it is searched and read on, page by page. */
export function useCustomerPages(view: CustomerListView, first: CustomerPage) {
  const [text, setText] = useSearchText();
  const search = singleLine(text);
  const question = { search, state: view.state, mine: view.mine };
  const { answer, last, error, asking, askAgain } = useAnswer<CustomerPage>(
    SEARCH,
    search ? question : null,
  );
  const start = search ? (answer ?? last ?? first) : first;

  // Further pages belong to the page they continue: when that one changes,
  // they are gone, and no customer is shown twice or left out.
  const from = JSON.stringify([question, start.next]);
  const [more, setMore] = useState<CustomerPage & { from: string }>({
    from: "",
    customers: [],
    next: null,
  });
  const [loading, setLoading] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const further = more.from === from ? more : null;
  const next = asking ? null : (further ?? start).next;

  /** The next page; its first customer, to go on reading there. */
  const loadMore = async () => {
    setLoading(true);
    setMoreError(null);
    const page = await teamRequest<CustomerPage>(SEARCH, "POST", {
      ...question,
      after: next,
    });
    setLoading(false);
    if (!page.ok) {
      setMoreError(page.message);
      return null;
    }
    setMore({
      from,
      customers: [...(further?.customers ?? []), ...page.body.customers],
      next: page.body.next,
    });
    return page.body.customers[0]?.id ?? null;
  };

  return {
    text,
    setText,
    search,
    /** The former ones while a search is on its way. */
    customers: [...start.customers, ...(further?.customers ?? [])],
    more: next !== null,
    asking,
    error,
    askAgain,
    loading,
    loadMore,
    moreError,
  };
}
