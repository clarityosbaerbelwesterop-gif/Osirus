"use client";

import {
  ArrowRightToLine,
  CornerDownLeft,
  Delete,
  type LucideIcon,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { PersonInput } from "@/lib/live/action";
import type { Frame } from "@/lib/live/view";
import { Button } from "../ui/button";
import { textInputs } from "./hand-queue";

// The person holds the controls: what they do on the picture goes to the
// computer. The layer over the picture is a text field nobody sees, so that
// every keyboard works, with accents and with other scripts. Tab leaves it,
// so the keyboard is never caught in here; a key below sends one.

type Key = Extract<PersonInput, { do: "key" }>["key"];
const KEYS: Record<string, Key> = {
  Enter: "Enter",
  Escape: "Escape",
  Backspace: "Backspace",
  Delete: "Delete",
  ArrowDown: "ArrowDown",
  ArrowUp: "ArrowUp",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  Home: "Home",
  End: "End",
  PageDown: "PageDown",
  PageUp: "PageUp",
};

type Field = Frame["field"];
type Give = (input: PersonInput) => void;
const within = (value: number, size: number) =>
  Math.max(0, Math.min(size - 1, Math.round(value)));

export function Hand({
  size,
  field,
  onInput,
}: {
  size: { width: number; height: number };
  field: Field;
  onInput: Give;
}) {
  const layer = useRef<HTMLTextAreaElement>(null);
  const touch = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const give = useRef(onInput);
  useEffect(() => {
    give.current = onInput;
  }, [onInput]);

  const place = (event: { clientX: number; clientY: number }) => {
    const box = layer.current!.getBoundingClientRect();
    return {
      x: within(
        ((event.clientX - box.left) / box.width) * size.width,
        size.width,
      ),
      y: within(
        ((event.clientY - box.top) / box.height) * size.height,
        size.height,
      ),
    };
  };

  useEffect(() => {
    const area = layer.current;
    if (!area) return;
    area.focus({ preventScroll: true });
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const box = area.getBoundingClientRect();
      const line = event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? 400 : 1;
      const delta = Math.round(
        (event.deltaY * line * size.height) / Math.max(1, box.height),
      );
      if (!delta) return;
      give.current({
        do: "scroll",
        x: within(
          ((event.clientX - box.left) / box.width) * size.width,
          size.width,
        ),
        y: within(
          ((event.clientY - box.top) / box.height) * size.height,
          size.height,
        ),
        delta: Math.max(-2000, Math.min(2000, delta)),
      });
    };
    // React listens passively; here the page itself must not scroll.
    area.addEventListener("wheel", wheel, { passive: false });
    return () => area.removeEventListener("wheel", wheel);
  }, [size.width, size.height]);

  const letters = () => {
    const area = layer.current;
    if (!area?.value) return;
    textInputs(area.value).forEach(onInput);
    area.value = "";
  };

  const key = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.key === "Tab") return;
    // Right Alt on German keyboards counts as Ctrl and Alt: that is a letter.
    const shortcut = (event.ctrlKey || event.metaKey) && !event.altKey;
    const known: Key | undefined = shortcut
      ? { a: "Control+a" as const, z: "Control+z" as const }[
          event.key.toLowerCase()
        ]
      : event.key === " " && !field
        ? "Space"
        : KEYS[event.key];
    if (!known) return;
    event.preventDefault();
    onInput({ do: "key", key: known });
  };

  const drag = (event: PointerEvent) => {
    const from = touch.current;
    if (!from) return;
    const to = place(event);
    if (!from.moved && Math.abs(to.y - from.y) + Math.abs(to.x - from.x) < 10)
      return;
    const delta = from.y - to.y;
    touch.current = { ...to, moved: true };
    if (event.pointerType !== "mouse" && delta)
      onInput({ do: "scroll", ...to, delta });
  };

  return (
    <textarea
      ref={layer}
      className="lv-hand"
      aria-label="Bild des Cloud-Computers: klicken und tippen. Mit Tab verlässt du es."
      inputMode="none"
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="none"
      spellCheck={false}
      onPointerDown={(event) => {
        touch.current = { ...place(event), moved: false };
      }}
      onPointerMove={drag}
      onPointerCancel={() => {
        touch.current = null;
      }}
      onClick={(event) => {
        const moved = touch.current?.moved;
        touch.current = null;
        if (moved) return;
        const count = Math.max(1, Math.min(3, event.detail));
        onInput({
          do: "click",
          ...place(event),
          ...(count > 1 ? { count } : {}),
        });
      }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={key}
      onInput={(event) => {
        if (!(event.nativeEvent as InputEvent).isComposing) letters();
      }}
      onCompositionEnd={letters}
    />
  );
}

const ONSCREEN: { key: Key; label: string; icon?: LucideIcon }[] = [
  { key: "Enter", label: "Eingabe", icon: CornerDownLeft },
  { key: "Backspace", label: "Löschen", icon: Delete },
  { key: "Tab", label: "Tab", icon: ArrowRightToLine },
  { key: "Escape", label: "Esc" },
];

/** For a phone, and for keys that do something else here. */
export function HandKeys({ field, onInput }: { field: Field; onInput: Give }) {
  const [text, setText] = useState("");
  const secret = Boolean(field?.secret);
  const press = (key: Key) => onInput({ do: "key", key });
  return (
    <form
      className="lv-keys"
      onSubmit={(event) => {
        event.preventDefault();
        if (text) textInputs(text).forEach(onInput);
        else press("Enter");
        setText("");
      }}
    >
      <input
        className="input"
        // A password shows as dots; this is no password of Osirus to be kept.
        type={secret ? "password" : "text"}
        autoComplete={secret ? "one-time-code" : "off"}
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        value={text}
        maxLength={2000}
        aria-label={
          secret ? "Geheimes in das Feld tippen" : "Text in das Feld tippen"
        }
        placeholder={
          secret
            ? "Passwort oder Code, wird nicht gespeichert"
            : field
              ? "Text für das gewählte Feld"
              : "Erst ein Feld im Bild antippen"
        }
        onChange={(event) => setText(event.target.value)}
      />
      <Button type="submit" disabled={!text}>
        Eintippen
      </Button>
      <div className="lv-keys-row" role="group" aria-label="Tasten">
        {ONSCREEN.map(({ key, label, icon }) => (
          <Button
            key={key}
            size="sm"
            icon={icon}
            aria-label={`Taste ${label}`}
            onClick={() => press(key)}
          >
            {label}
          </Button>
        ))}
      </div>
    </form>
  );
}
