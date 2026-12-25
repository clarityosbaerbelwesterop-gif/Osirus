"use client";

import { useEffect, useState } from "react";
import { teamRequest } from "../request";

type Heard<T> = { to: string; answer: T | null; error: string | null };

/**
 * What the server says to what is being typed, asked once the typing pauses.
 * Only the answer to the present question counts, however late others arrive.
 */
export function useAnswer<T>(path: string, question: object | null) {
  const asked = question === null ? null : JSON.stringify(question);
  const [heard, setHeard] = useState<Heard<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (asked === null) return;
    let current = true;
    const timer = setTimeout(async () => {
      const said = await teamRequest<T>(path, "POST", JSON.parse(asked));
      if (!current) return;
      setHeard(
        said.ok
          ? { to: asked, answer: said.body, error: null }
          : { to: asked, answer: null, error: said.message },
      );
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [path, asked, attempt]);
  const now = heard?.to === asked ? heard : null;
  return {
    answer: now?.answer ?? null,
    /** The answer to an earlier question, to be shown until this one is. */
    last: heard?.answer ?? null,
    error: now?.error ?? null,
    asking: asked !== null && now === null,
    askAgain: () => {
      setHeard(null);
      setAttempt((one) => one + 1);
    },
  };
}
