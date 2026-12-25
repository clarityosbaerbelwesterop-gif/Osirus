"use client";

import { ArrowUp, Mic } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cx } from "../ui/cx";

export type Voice = {
  /** False: this browser recognises no speech, so there is no microphone. */
  possible: boolean;
  listening: boolean;
  toggle: () => void;
};

export const MOST_LETTERS = 2000;

/** Where the person says or types what they want. */
export function Box({
  value,
  label,
  placeholder,
  send,
  voice,
  disabled,
  small,
  children,
  onChange,
  onSend,
}: {
  value: string;
  label: string;
  placeholder: string;
  /** What the round button does. */
  send: string;
  voice: Voice;
  disabled?: boolean;
  /** One line that grows, beside the buttons. */
  small?: boolean;
  children?: ReactNode;
  onChange: (value: string) => void;
  onSend: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const area = field.current;
    if (!area) return;
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight}px`;
  }, [value]);
  const empty = !value.trim();
  return (
    <form
      className={cx("ac-composer", small && "lv-box")}
      onSubmit={(event) => {
        event.preventDefault();
        if (!empty && !disabled) onSend();
      }}
    >
      <textarea
        ref={field}
        className="ac-input"
        rows={1}
        maxLength={MOST_LETTERS}
        value={value}
        aria-label={label}
        placeholder={voice.listening ? "Ich höre zu …" : placeholder}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (
            event.key !== "Enter" ||
            event.shiftKey ||
            event.nativeEvent.isComposing
          )
            return;
          event.preventDefault();
          if (!empty && !disabled) onSend();
        }}
      />
      <div className="ac-composer-bar">
        {children}
        <span className="ac-composer-spacer" />
        {voice.possible ? (
          <button
            type="button"
            className={cx("ac-tool lv-mic", voice.listening && "ac-tool-on")}
            aria-pressed={voice.listening}
            aria-label={voice.listening ? "Nicht mehr zuhören" : "Sprechen"}
            title="Sprechen über die Spracherkennung deines Browsers"
            onClick={voice.toggle}
          >
            <Mic size={19} aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="submit"
          className="ac-send"
          disabled={empty || disabled}
          aria-label={send}
        >
          <ArrowUp size={21} aria-hidden="true" />
        </button>
      </div>
    </form>
  );
}
