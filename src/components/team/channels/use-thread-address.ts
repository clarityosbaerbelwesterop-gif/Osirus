"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";

const NAME = "faden";

/**
 * The open thread stands in the address: going back closes it, a reload and
 * a bookmark keep it. Changing it asks nothing of the server.
 *
 * @param linked The thread a link to one of its answers leads into.
 */
export function useThreadAddress(linked: string | null) {
  const params = useSearchParams();
  const open = params.get(NAME);
  /** Opened from here, so there is a page to go back to. */
  const entered = useRef(false);

  const set = useCallback(
    (id: string | null, how: "pushState" | "replaceState") => {
      const next = new URLSearchParams(window.location.search);
      if (id) next.set(NAME, id);
      else next.delete(NAME);
      const query = next.toString();
      window.history[how](
        null,
        "",
        `${window.location.pathname}${query ? `?${query}` : ""}`,
      );
    },
    [],
  );

  useEffect(() => {
    if (linked) set(linked, "replaceState");
  }, [linked, set]);
  useEffect(() => {
    if (!open) entered.current = false;
  }, [open]);

  return {
    open,
    /**
     * @param byItself Nobody asked for it: it takes no other thread's place,
     * and going back leads to where one was before.
     */
    enter: useCallback(
      (id: string, byItself = false) => {
        const already = new URLSearchParams(window.location.search).get(NAME);
        if (byItself && !already) return set(id, "replaceState");
        if (byItself || already === id) return;
        // From one thread to the next: back leads out of both.
        set(id, already ? "replaceState" : "pushState");
        if (!already) entered.current = true;
      },
      [set],
    ),
    leave: useCallback(() => {
      if (entered.current) window.history.back();
      else set(null, "replaceState");
    }, [set]),
  };
}
