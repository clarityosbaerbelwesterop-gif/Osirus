"use client";

import type { MessageView } from "@/lib/teams/channel-types";
import { personName } from "@/lib/teams/channel-words";
import { Button } from "../../ui/button";
import { together } from "./flow";
import { usePeople } from "./hub";
import { Head } from "./message";
import { MessageText } from "./message-text";
import type { Unsent } from "./unsent";

export type UnsentActions = {
  retry: (message: Unsent) => void;
  discard: (key: string) => void;
};

/** One's own messages before the team has them, below all the others. */
export function UnsentMessages({
  waiting,
  last,
  actions,
}: {
  waiting: Unsent[];
  /** What stands right above them. */
  last: MessageView | null;
  actions: UnsentActions;
}) {
  const { me } = usePeople();
  const own = (message: Unsent) => ({
    authorId: me.userId,
    answer: null,
    createdAt: message.createdAt,
  });
  return waiting.map((message, index) => {
    const before = waiting[index - 1];
    return (
      <UnsentMessage
        key={message.key}
        message={message}
        head={!together(before ? own(before) : last, own(message))}
        actions={actions}
      />
    );
  });
}

function UnsentMessage({
  message,
  head,
  actions,
}: {
  message: Unsent;
  head: boolean;
  actions: UnsentActions;
}) {
  const { members, me, names } = usePeople();
  return (
    <li
      className="channel-message channel-unsent"
      data-head={head || undefined}
      data-failed={message.failed ? true : undefined}
    >
      <Head
        head={head}
        name={personName(me.userId, members)}
        authorId={me.userId}
        createdAt={message.createdAt}
      />
      <div className="channel-message-body">
        <MessageText text={message.body} names={names} />
        {message.failed ? (
          <div className="channel-failed" role="alert">
            <p>{`Nicht gesendet. ${message.failed}`}</p>
            <div className="row row-wrap">
              <Button size="sm" onClick={() => actions.retry(message)}>
                Noch einmal senden
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => actions.discard(message.key)}
              >
                Verwerfen
              </Button>
            </div>
          </div>
        ) : (
          <p className="channel-aside channel-sending">wird gesendet …</p>
        )}
      </div>
    </li>
  );
}
