"use client";

import { useState } from "react";
import type { RememberedFact } from "@/lib/agents/memories";

type State = "kept" | "undoing" | "gone" | "failed";

/** Under an answer: what the bot just kept, with a way to take it back. */
export function RememberedFacts(props: {
  botId: string;
  facts: RememberedFact[];
}) {
  const [states, setStates] = useState<Record<string, State>>({});
  const undo = async (id: string) => {
    const set = (state: State) =>
      setStates((current) => ({ ...current, [id]: state }));
    set("undoing");
    const response = await fetch(`/api/agents/${props.botId}/memories/${id}`, {
      method: "DELETE",
    }).catch(() => null);
    // Deleted elsewhere in the meantime is just as gone.
    set(response?.ok || response?.status === 404 ? "gone" : "failed");
  };
  return (
    <ul className="ac-remembered" role="status">
      {props.facts.map(({ id, fact }) => {
        const state = states[id] ?? "kept";
        return (
          <li key={id}>
            {state === "gone" ? (
              "Wieder vergessen."
            ) : (
              <>
                <span>
                  {state === "failed"
                    ? "Das hat nicht geklappt. Noch gemerkt: "
                    : "Gemerkt: "}
                  {fact}
                </span>
                <button
                  type="button"
                  className="ac-action"
                  aria-label={`Rückgängig: ${fact}`}
                  disabled={state === "undoing"}
                  onClick={() => void undo(id)}
                >
                  Rückgängig
                </button>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}
