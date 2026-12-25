"use client";

import { Dialog } from "@base-ui/react/dialog";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CHANNEL_LIMITS, type ChannelView } from "@/lib/teams/channel-types";
import { Button } from "../../ui/button";
import { Field } from "../../ui/field";
import { teamRequest } from "../request";
import { useHub, usePeople } from "./hub";

type Props = {
  /** The channel to change; without one a new one is made. */
  channel?: ChannelView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: () => void;
};

/** Open a channel, or say anew what one is called and what it is for. */
export function ChannelForm(props: Props) {
  const { channel, open, onOpenChange } = props;
  return (
    <Dialog.Root open={open} onOpenChange={(next) => onOpenChange(next)}>
      <Dialog.Portal>
        <Dialog.Backdrop className="overlay" />
        <Dialog.Popup className="dialog channel-dialog">
          <Dialog.Title className="dialog-title">
            {channel ? "Kanal ändern" : "Neuer Kanal"}
          </Dialog.Title>
          <Dialog.Description className="dialog-description">
            Alle im Team lesen mit und können schreiben. Private Kanäle und
            Direktnachrichten gibt es nicht.
          </Dialog.Description>
          <Fields {...props} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Fields({ channel, onOpenChange, onCreated }: Props) {
  const router = useRouter();
  const { put } = useHub();
  const { me } = usePeople();
  const [name, setName] = useState(channel?.name ?? "");
  const [purpose, setPurpose] = useState(channel?.purpose ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    const answer = await teamRequest<{ channel: { id: string } }>(
      "/api/teams/channels",
      "POST",
      { name, purpose },
    );
    if (!answer.ok) return answer.message;
    const { id } = answer.body.channel;
    put({
      id,
      name: name.trim(),
      purpose: purpose.trim(),
      general: false,
      createdBy: me.userId,
      archived: false,
      unread: 0,
      mentions: 0,
    });
    onCreated?.();
    router.push(`/app/team/channels/${id}` as Route);
    return null;
  };
  const change = async (what: Partial<ChannelView>) => {
    const answer = await teamRequest<{ channel: ChannelView }>(
      `/api/teams/channels/${channel!.id}`,
      "PATCH",
      what,
    );
    if (!answer.ok) return answer.message;
    put(answer.body.channel);
    return null;
  };
  const run = async (task: () => Promise<string | null>) => {
    setBusy(true);
    const refused = await task();
    setBusy(false);
    setError(refused);
    if (!refused) onOpenChange(false);
  };

  return (
    <form
      className="channel-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim()) return setError("Der Kanal braucht einen Namen.");
        void run(channel ? () => change({ name, purpose }) : create);
      }}
    >
      <Field label="Name" error={error}>
        {(props) => (
          <input
            {...props}
            className="input"
            value={name}
            maxLength={CHANNEL_LIMITS.name}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        )}
      </Field>
      <Field label="Worum geht es? (freiwillig)">
        {(props) => (
          <input
            {...props}
            className="input"
            value={purpose}
            maxLength={CHANNEL_LIMITS.purpose}
            autoComplete="off"
            onChange={(event) => setPurpose(event.target.value)}
          />
        )}
      </Field>
      <div className="dialog-actions">
        {channel ? (
          <Button
            className="channel-archive-button"
            variant="danger-quiet"
            disabled={busy}
            onClick={() => void run(() => change({ archived: true }))}
          >
            Archivieren
          </Button>
        ) : null}
        <Dialog.Close className="btn btn-secondary" disabled={busy}>
          Abbrechen
        </Dialog.Close>
        <Button type="submit" variant="primary" disabled={busy}>
          {channel ? "Speichern" : "Kanal anlegen"}
        </Button>
      </div>
    </form>
  );
}
