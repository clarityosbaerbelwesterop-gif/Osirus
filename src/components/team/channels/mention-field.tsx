"use client";

import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
} from "react";
import { awayUntil } from "@/lib/teams/channel-words";
import {
  AI_NAME,
  complete,
  mentionAt,
  suggestions,
  type Suggestion,
} from "@/lib/teams/mentions";
import { canManage } from "@/lib/teams/types";
import { dayLabel, initials } from "@/lib/teams/words";
import { OsirusMark } from "../../shell/osirus-mark";
import { usePeople } from "./hub";

/** The field grows with its text up to here, then it scrolls. */
const MOST_HEIGHT = 200;

export type FieldHandle = {
  focus: () => void;
  /** Begin a mention where the cursor is. */
  mention: () => void;
};

/**
 * A field for a message. Enter sends, Shift+Enter starts a new line, and an
 * @ offers the people of the team, by keyboard as well as by pointer.
 */
export function MentionField({
  ref,
  label,
  value,
  placeholder,
  describedBy,
  focused,
  onChange,
  onEnter,
  onEscape,
}: {
  ref?: Ref<FieldHandle>;
  label: string;
  value: string;
  placeholder?: string;
  describedBy?: string;
  /** Take the focus on appearing, with the cursor at the end. */
  focused?: boolean;
  onChange: (value: string) => void;
  onEnter: () => void;
  onEscape?: () => void;
}) {
  const { members, me } = usePeople();
  const field = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const [cursor, setCursor] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  /** The mention whose suggestions were closed, by where it begins. */
  const [closed, setClosed] = useState<number | null>(null);
  /** Where the cursor belongs once a suggestion stands in the text. */
  const wanted = useRef<number | null>(null);

  const typed = cursor === null ? null : mentionAt(value, cursor);
  const offered =
    typed && typed.start !== closed
      ? suggestions(
          typed.query,
          members.filter((one) => one.userId !== me.userId),
          { askAi: true, callEveryone: canManage(me.role) },
        )
      : [];
  // Written out by hand already: Enter sends instead of repeating it.
  const spelledOut =
    offered.length === 1 &&
    offered[0]!.name.toLowerCase() === typed?.query.toLowerCase();
  const options = spelledOut ? [] : offered;
  const chosen = Math.min(active, options.length - 1);

  useImperativeHandle(ref, () => ({
    focus: () => field.current?.focus(),
    mention: () => {
      const node = field.current;
      if (!node) return;
      const at = node.selectionStart;
      // A mention does not begin in the middle of a word.
      const sign = /\S$/.test(value.slice(0, at)) ? " @" : "@";
      wanted.current = at + sign.length;
      setClosed(null);
      onChange(value.slice(0, at) + sign + value.slice(at));
      node.focus();
    },
  }));

  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, MOST_HEIGHT)}px`;
    if (wanted.current === null) return;
    node.setSelectionRange(wanted.current, wanted.current);
    setCursor(wanted.current);
    wanted.current = null;
  }, [value]);

  useEffect(() => {
    const node = field.current;
    if (!focused || !node) return;
    node.focus();
    node.setSelectionRange(node.value.length, node.value.length);
  }, [focused]);

  const pick = (option: Suggestion) => {
    if (!typed || cursor === null) return;
    const next = complete(value, cursor, typed.start, option.name);
    wanted.current = next.cursor;
    setActive(0);
    onChange(next.text);
    field.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (options.length) {
      const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (move) {
        event.preventDefault();
        setActive((chosen + move + options.length) % options.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        pick(options[chosen]!);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setClosed(typed!.start);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      onEnter();
    }
    if (event.key === "Escape" && onEscape) {
      event.stopPropagation();
      onEscape();
    }
  };

  return (
    <div className="channel-field">
      <textarea
        ref={field}
        className="channel-input"
        aria-label={label}
        aria-describedby={describedBy}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-controls={options.length ? listId : undefined}
        aria-activedescendant={
          options.length ? `${listId}-${chosen}` : undefined
        }
        value={value}
        placeholder={placeholder}
        rows={1}
        onChange={(event) => {
          setCursor(event.target.selectionStart);
          setActive(0);
          onChange(event.target.value);
        }}
        onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
        onBlur={() => {
          setCursor(null);
          setClosed(null);
        }}
        onKeyDown={onKeyDown}
      />
      {options.length ? (
        <ul
          className="channel-suggestions"
          id={listId}
          role="listbox"
          aria-label="Wen meinst du?"
        >
          {options.map((option, index) => (
            <li
              key={option.userId ?? option.kind}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === chosen}
              // The field keeps the focus, and with it the keyboard.
              onPointerDown={(event) => event.preventDefault()}
              onPointerMove={() => setActive(index)}
              onClick={() => pick(option)}
            >
              <SuggestionText option={option} />
            </li>
          ))}
        </ul>
      ) : null}
      <span className="sr-only" role="status">
        {options.length
          ? `${options.length === 1 ? "Ein Vorschlag" : `${options.length} Vorschläge`}: ${options[chosen]!.name}. Mit Eingabe übernehmen.`
          : ""}
      </span>
    </div>
  );
}

function SuggestionText({ option }: { option: Suggestion }) {
  const { absences, day } = usePeople();
  const away = awayUntil(option.userId, absences, day);
  return (
    <>
      {option.kind === "ai" ? (
        <OsirusMark size={24} />
      ) : (
        <span className="avatar team-avatar-sm" aria-hidden="true">
          {option.kind === "everyone" ? "@" : initials(option.name)}
        </span>
      )}
      <span className="channel-suggestion">
        <span className="wrap-anywhere">
          {option.kind === "everyone" ? "Alle im Team" : option.name}
        </span>
        <span className="subtle">
          {option.name === AI_NAME && option.kind === "ai"
            ? "Die KI antwortet im Faden"
            : option.kind === "everyone"
              ? "@alle benachrichtigt jede und jeden"
              : away
                ? `Abwesend bis ${dayLabel(away)}`
                : null}
        </span>
      </span>
    </>
  );
}
