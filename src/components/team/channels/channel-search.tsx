"use client";

import type { Route } from "next";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { SearchHit } from "@/lib/teams/channel-types";
import { authorName } from "@/lib/teams/channel-words";
import { whenLabel } from "@/lib/teams/words";
import { Button } from "../../ui/button";
import { teamRequest } from "../request";
import { useHub, usePeople } from "./hub";
import { messageId } from "./message";

/** The search waits for the end of a word. */
const PAUSE_MS = 350;

type Page = { hits: SearchHit[]; more: boolean };
type Found = Page & { query: string };

/** Messages with all the words, newest first, from every channel. */
export function SearchResults({
  query,
  onChosen,
}: {
  query: string;
  onChosen?: () => void;
}) {
  /** Of the words before these, until there is an answer to them. */
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const search = useCallback(
    async (before: number | null, signal?: AbortSignal) => {
      const words = new URLSearchParams({ q: query });
      if (before !== null) words.set("before", String(before));
      const answer = await teamRequest<Page>(
        `/api/teams/channels/search?${words}`,
        "GET",
        undefined,
        { signal },
      );
      if (signal?.aborted) return;
      setError(answer.ok ? null : answer.message);
      if (!answer.ok) return;
      const { hits, more } = answer.body;
      setFound((known) => {
        if (before === null || !known) return { query, hits, more };
        // Other words were typed meanwhile: this belongs to the former ones.
        if (known.query !== query) return known;
        return { query, hits: [...known.hits, ...hits], more };
      });
    },
    [query],
  );
  useEffect(() => {
    const stop = new AbortController();
    const timer = setTimeout(() => void search(null, stop.signal), PAUSE_MS);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [search]);

  const answered = found?.query === query;
  const more = async () => {
    setBusy(true);
    await search((answered && found.hits.at(-1)?.position) || null);
    setBusy(false);
  };
  return (
    <section className="channel-results" aria-label="Suchergebnisse">
      <p className="subtle" role="status">
        {error ? "" : answered ? summary(found) : "Es wird gesucht …"}
      </p>
      {found?.hits.length ? (
        <ul>
          {found.hits.map((hit) => (
            <li key={hit.id}>
              <Hit hit={hit} onChosen={onChosen} />
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {error || (answered && found.more) ? (
        <Button size="sm" disabled={busy} onClick={() => void more()}>
          {error ? "Noch einmal versuchen" : "Weitere Treffer"}
        </Button>
      ) : null}
    </section>
  );
}

const summary = ({ hits, more }: Found) =>
  hits.length === 0
    ? "Nichts gefunden. Alle Wörter müssen in derselben Nachricht stehen; der Anfang eines Worts genügt."
    : hits.length === 1
      ? "1 Treffer"
      : `${more ? "Die neuesten " : ""}${hits.length} Treffer`;

function Hit({ hit, onChosen }: { hit: SearchHit; onChosen?: () => void }) {
  const { channels } = useHub();
  const { members } = usePeople();
  const channel = channels.find((one) => one.id === hit.channelId);
  return (
    <Link
      className="channel-hit"
      href={`/app/team/channels/${hit.channelId}?nachricht=${hit.id}` as Route}
      onClick={() => {
        // Already there, but scrolled away: the address stays the same.
        document
          .getElementById(messageId(hit.threadId ?? hit.id, false))
          ?.scrollIntoView({ block: "center" });
        onChosen?.();
      }}
    >
      <strong className="truncate">
        {authorName(
          { answer: hit.byAi ? "done" : null, authorId: hit.authorId },
          members,
        )}
      </strong>
      <span className="wrap-anywhere">
        {hit.excerpt.map((part, index) =>
          part.found ? (
            <mark key={index}>{part.text}</mark>
          ) : (
            <span key={index}>{part.text}</span>
          ),
        )}
      </span>
      <span className="subtle wrap-anywhere">
        {channel ? `${hit.threadId ? "Faden in " : ""}${channel.name}, ` : ""}
        {whenLabel(hit.createdAt)}
      </span>
    </Link>
  );
}
