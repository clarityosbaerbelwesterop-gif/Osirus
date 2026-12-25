"use client";

import { ArrowUp, AtSign } from "lucide-react";
import { useId, useImperativeHandle, useRef, type Ref } from "react";
import { CHANNEL_LIMITS } from "@/lib/teams/channel-types";
import { addressees } from "@/lib/teams/mentions";
import { canManage } from "@/lib/teams/types";
import { IconButton } from "../../ui/icon-button";
import { useHub, usePeople } from "./hub";
import { MentionField, type FieldHandle } from "./mention-field";
import { keepDraft, useDraft } from "./unsent";

/** From here on the field says how much room is left. */
const NEARLY_FULL = CHANNEL_LIMITS.message - 500;

/** Where one writes: into a channel, or into one of its threads. */
export function Composer({
  ref,
  place,
  label,
  placeholder,
  onSend,
}: {
  ref?: Ref<FieldHandle>;
  /** The channel or the message above the thread; drafts are kept by it. */
  place: string;
  label: string;
  placeholder: string;
  onSend: (body: string) => void;
}) {
  const { owner } = useHub();
  const { members, me } = usePeople();
  const draft = useDraft(owner, place);
  const field = useRef<FieldHandle>(null);
  const noteId = useId();
  useImperativeHandle(ref, () => ({
    focus: () => field.current?.focus(),
    mention: () => field.current?.mention(),
  }));

  const body = draft.trim();
  const tooLong = body.length > CHANNEL_LIMITS.message;
  const submit = () => {
    if (!body || tooLong) return;
    onSend(body);
    keepDraft(owner, place, "");
  };
  const note =
    body.length > NEARLY_FULL
      ? `${body.length.toLocaleString("de-DE")} von ${CHANNEL_LIMITS.message.toLocaleString("de-DE")} Zeichen${tooLong ? ". Kürze den Text oder teile ihn auf." : ""}`
      : !canManage(me.role) && addressees(draft, members).everyone
        ? "„@alle“ ruft nur, wer das Team leitet oder verwaltet. Deine Nachricht geht trotzdem raus, benachrichtigt wird davon niemand."
        : null;

  return (
    <form
      className="channel-composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="channel-composer-row">
        <IconButton
          label="Jemanden erwähnen"
          icon={AtSign}
          onClick={() => field.current?.mention()}
        />
        <MentionField
          ref={field}
          label={label}
          value={draft}
          placeholder={placeholder}
          describedBy={note ? noteId : undefined}
          onChange={(text) => keepDraft(owner, place, text)}
          onEnter={submit}
        />
        <IconButton
          type="submit"
          label="Senden"
          icon={ArrowUp}
          tone="primary"
          tooltip={false}
          disabled={!body || tooLong}
        />
      </div>
      {note ? (
        <p
          id={noteId}
          className={tooLong ? "field-error" : "field-hint"}
          role="status"
        >
          {note}
        </p>
      ) : null}
    </form>
  );
}
