"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

/** After so many unanswered looks in a row the page says it may be behind. */
const MISSED = 2;

/**
 * Looks again every `everyMs` while the tab is in front, and at once when it
 * comes back to the front. Null: nothing changes by itself, only the return
 * counts. True once the page may be behind.
 */
export function usePolling(
  load: () => Promise<boolean>,
  everyMs: number | null,
) {
  const [behind, setBehind] = useState(false);
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  }, [load]);

  useEffect(() => {
    let timer: number | undefined;
    let gone = false;
    let missed = 0;
    const plan = () => {
      window.clearTimeout(timer);
      if (!gone && everyMs !== null && !document.hidden)
        timer = window.setTimeout(() => void look(), everyMs);
    };
    const look = async () => {
      window.clearTimeout(timer);
      const answered = await latest.current().catch(() => false);
      if (gone) return;
      missed = answered ? 0 : missed + 1;
      setBehind(missed >= MISSED);
      plan();
    };
    const onVisibility = () => {
      if (document.hidden) window.clearTimeout(timer);
      else void look();
    };
    plan();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      gone = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [everyMs]);

  return behind;
}

function everySecond(tick: () => void) {
  const timer = window.setInterval(tick, 1000);
  return () => window.clearInterval(timer);
}

/** The time, by the second. Null while the page is still the server's. */
export function useNow() {
  return useSyncExternalStore(
    everySecond,
    () => Math.floor(Date.now() / 1000) * 1000,
    () => null,
  );
}
