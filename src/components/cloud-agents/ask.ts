"use client";

import { useRef } from "react";

/** What the API answered, or in words why it did not. */
export type Answer<T> =
  { ok: true; body: T } | { ok: false; status: number | null; message: string };

export async function ask<T>(
  path: string,
  method: "GET" | "POST" | "PATCH" = "GET",
  body?: unknown,
): Promise<Answer<T>> {
  const response = await fetch(path, {
    method,
    cache: "no-store",
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  }).catch(() => null);
  const answer = (await response?.json().catch(() => null)) as
    (T & { message?: unknown }) | null | undefined;
  if (response?.ok && answer) return { ok: true, body: answer };
  return {
    ok: false,
    status: response?.status ?? null,
    message:
      typeof answer?.message === "string"
        ? answer.message
        : response
          ? "Das hat nicht geklappt. Versuch es gleich noch einmal."
          : "Osirus ist gerade nicht erreichbar. Prüf deine Verbindung und versuch es noch einmal.",
  };
}

/**
 * Keys for starts. A start whose answer got lost keeps its key when the same
 * one is sent again, so the server starts it once.
 */
export function useStartKeys() {
  const open = useRef<{ key: string; what: string } | null>(null);
  return {
    keyFor(wish: unknown) {
      const what = JSON.stringify(wish);
      if (open.current?.what !== what)
        open.current = { key: crypto.randomUUID(), what };
      return open.current.key;
    },
    /** The server answered: the next start is another one. */
    answered() {
      open.current = null;
    },
  };
}
