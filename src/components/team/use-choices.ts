"use client";

import { useRef, useState } from "react";
import { teamRequest } from "./request";
import { useRefresh } from "./use-refresh";

/**
 * For fields that are stored the moment something is chosen: the choice is
 * shown at once and given up again when the server says no.
 */
export function useChoices<T extends Record<string, unknown>>(
  path: string,
  stored: T,
) {
  const { refresh } = useRefresh();
  // What was chosen here, until the page shows a later state.
  const version = JSON.stringify(stored);
  const [chosen, setChosen] = useState({ on: "", fields: {} as Partial<T> });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const waiting = useRef<Partial<T>>({});
  const sending = useRef(false);
  const fields = chosen.on === version ? chosen.fields : {};

  const change = async (field: Partial<T>) => {
    setChosen({ on: version, fields: { ...fields, ...field } });
    setError(null);
    setSaved(false);
    Object.assign(waiting.current, field);
    // One request at a time, so quick choices are stored in their order.
    if (sending.current) return;
    sending.current = true;
    while (Object.keys(waiting.current).length) {
      const next = waiting.current;
      waiting.current = {};
      const answer = await teamRequest(path, "PATCH", next);
      if (answer.ok) continue;
      waiting.current = {};
      sending.current = false;
      setChosen({ on: "", fields: {} });
      setError(answer.message);
      return refresh();
    }
    sending.current = false;
    refresh(() => setSaved(true));
  };

  return { shown: { ...stored, ...fields } as T, change, error, saved };
}
