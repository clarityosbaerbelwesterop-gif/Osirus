"use client";

import { useSyncExternalStore } from "react";
import type { MessageView } from "@/lib/teams/channel-types";
import { teamRequest } from "../request";

// What somebody has written and the team does not have yet: drafts, and
// messages on their way. It lives in the memory of this tab, so it survives
// a look at the tasks. It is never put into the browser's storage, where the
// next person at a shared computer would find it.

export type Unsent = {
  /** With it the message is stored once, however often it is sent. */
  key: string;
  channelId: string;
  threadId: string | null;
  body: string;
  createdAt: string;
  /** Why it did not arrive; null while it is on its way. */
  failed: string | null;
};

type Kept = {
  /** By the channel or the thread they are written in. */
  drafts: ReadonlyMap<string, string>;
  messages: readonly Unsent[];
};

const NOTHING: Kept = { drafts: new Map(), messages: [] };
/** By team and person: whoever signs in after somebody sees their own. */
const kept = new Map<string, Kept>();
const listeners = new Set<() => void>();

/** A message without an answer for so long is given up, to be sent again. */
const SEND_MS = 20_000;
/** An arrived message is kept so long, until the channel shows it. */
const ARRIVED_MS = 1_000;

const of = (owner: string) => kept.get(owner) ?? NOTHING;

function change(owner: string, patch: Partial<Kept>) {
  kept.set(owner, { ...of(owner), ...patch });
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useDraft = (owner: string, place: string) =>
  useSyncExternalStore(
    subscribe,
    () => of(owner).drafts.get(place) ?? "",
    () => "",
  );

export const useUnsent = (owner: string) =>
  useSyncExternalStore(
    subscribe,
    () => of(owner).messages,
    () => NOTHING.messages,
  );

export function keepDraft(owner: string, place: string, text: string) {
  const drafts = new Map(of(owner).drafts);
  if (text) drafts.set(place, text);
  else drafts.delete(place);
  change(owner, { drafts });
}

export const discard = (owner: string, key: string) =>
  change(owner, {
    messages: of(owner).messages.filter((one) => one.key !== key),
  });

const update = (owner: string, key: string, patch: Partial<Unsent>) =>
  change(owner, {
    messages: of(owner).messages.map((one) =>
      one.key === key ? { ...one, ...patch } : one,
    ),
  });

/** One at a time: messages arrive in the order they were written. */
let queue: Promise<unknown> = Promise.resolve();

/** Send a message, or once more one that failed. */
export function send(
  owner: string,
  message: Unsent,
  arrived: (messages: MessageView[]) => void,
) {
  const { key, channelId, threadId, body } = message;
  if (of(owner).messages.some((one) => one.key === key))
    update(owner, key, { failed: null });
  else change(owner, { messages: [...of(owner).messages, message] });
  queue = queue.then(async () => {
    const answer = await teamRequest<{ messages: MessageView[] }>(
      `/api/teams/channels/${channelId}/messages`,
      "POST",
      { key, body, threadId },
      { keepalive: true, signal: AbortSignal.timeout(SEND_MS) },
    );
    if (!answer.ok) return update(owner, key, { failed: answer.message });
    arrived(answer.body.messages);
    // Not in the same breath: between the two it would be gone for a moment.
    window.setTimeout(() => discard(owner, key), ARRIVED_MS);
  });
}
