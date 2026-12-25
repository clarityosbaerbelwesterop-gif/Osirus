"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useRef, useState } from "react";
import type { ChannelView, RecapView } from "@/lib/teams/channel-types";
import { AI_NAME } from "@/lib/teams/mentions";
import { OsirusMark } from "../../shell/osirus-mark";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { teamRequest } from "../request";
import { BY_AI, Writing } from "./message";
import { MessageText } from "./message-text";

type State =
  | { kind: "reading" }
  | { kind: "told"; recap: RecapView }
  | { kind: "failed"; message: string };

/**
 * "Was war los?": the AI sums up what is new in the channel, for whoever asks
 * and nobody else. It is kept nowhere, not on this page either: closed, it is
 * gone.
 */
export function Recap({
  channel,
  after,
  offered,
}: {
  channel: ChannelView;
  /** The reader knows what stands up to here. */
  after: number;
  offered: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>({ kind: "reading" });
  const button = useRef<HTMLButtonElement>(null);
  const asking = useRef<AbortController | null>(null);
  // Nobody waits for it any more: the AI stops as well.
  const stop = () => asking.current?.abort();
  useEffect(() => stop, []);

  const ask = async () => {
    const request = new AbortController();
    asking.current = request;
    setOpen(true);
    setState({ kind: "reading" });
    const answer = await teamRequest<RecapView>(
      `/api/teams/channels/${channel.id}/recap`,
      "POST",
      { after },
      { signal: request.signal },
    );
    if (request.signal.aborted) return;
    setState(
      answer.ok
        ? { kind: "told", recap: answer.body }
        : { kind: "failed", message: answer.message },
    );
  };

  return (
    <>
      {offered || open ? (
        <Button
          ref={button}
          size="sm"
          aria-haspopup="dialog"
          onClick={() => void ask()}
        >
          Was war los?
        </Button>
      ) : null}
      <Dialog.Root
        open={open}
        onOpenChange={(next) => {
          if (next) return;
          stop();
          setOpen(false);
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="overlay" />
          <Dialog.Popup
            className="dialog channel-dialog channel-recap"
            // Everything may count as seen by now, and the button be gone.
            finalFocus={() =>
              button.current ??
              document.querySelector<HTMLElement>(".channel-box")
            }
          >
            <Dialog.Title className="dialog-title">Was war los?</Dialog.Title>
            <Dialog.Description className="dialog-description">
              {`Was in „${channel.name}“ neu für dich ist, kurz zusammengefasst. Nur du siehst es, gespeichert wird es nicht.`}
            </Dialog.Description>
            <p className="sr-only" role="status">
              {state.kind === "told" ? "Die Zusammenfassung ist da." : ""}
            </p>
            {state.kind === "reading" ? (
              <Writing what="liest nach" />
            ) : state.kind === "failed" ? (
              <p className="field-error" role="alert">
                {state.message}
              </p>
            ) : (
              <Told recap={state.recap} />
            )}
            <div className="dialog-actions">
              {state.kind === "failed" ? (
                <Button onClick={() => void ask()}>
                  Noch einmal versuchen
                </Button>
              ) : null}
              <Dialog.Close className="btn btn-secondary">
                {state.kind === "reading" ? "Abbrechen" : "Schließen"}
              </Dialog.Close>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

function Told({ recap }: { recap: RecapView }) {
  return (
    <div
      className="channel-told"
      role="region"
      aria-label="Zusammenfassung"
      tabIndex={0}
    >
      <p className="channel-message-head">
        <OsirusMark size={20} />
        <strong>{AI_NAME}</strong>
        <Badge tone="accent">KI</Badge>
      </p>
      <MessageText text={recap.text} />
      <p className="channel-aside">
        {recap.more
          ? `Gelesen sind die neuesten ${recap.read} Nachrichten, davor steht noch mehr. `
          : null}
        {BY_AI}
      </p>
    </div>
  );
}
