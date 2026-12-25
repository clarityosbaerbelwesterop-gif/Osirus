"use client";

import {
  ArrowLeft,
  Globe,
  Hand as HandIcon,
  Lock,
  Plus,
  Square,
  Undo2,
} from "lucide-react";
import type { Route } from "next";
import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { PersonInput } from "@/lib/live/action";
import type { LiveView as Session } from "@/lib/live/view";
import { TopBar } from "../shell/top-bar";
import { Badge } from "../ui/badge";
import { Button, ButtonLink } from "../ui/button";
import { Activity, StateBadge } from "./activity";
import { Box, type Voice } from "./box";
import {
  ApprovalCard,
  Choices,
  EndCard,
  HandoverCard,
  PageQuestion,
  QuestionCard,
  ResultCard,
} from "./cards";
import { Hand, HandKeys } from "./hand";
import { addressOf } from "./hand-queue";
import type { Screen } from "./screen-state";
import { Stage } from "./stage";

/** What the person is waiting for right now. */
export type Busy = "stop" | "control" | "decision" | "say" | null;

/** The page has asked back about something the person did. */
export type Aside =
  | { type: "question"; text: string; input: PersonInput }
  | { type: "choices"; options: string[]; at: { x: number; y: number } };

export type LiveActions = {
  say: () => void;
  stop: () => void;
  control: (holder: "person" | "osirus") => void;
  decide: (id: string, allowed: boolean) => void;
  retry: (id: string) => void;
  input: (input: PersonInput) => void;
  answer: (aside: Aside, answer: boolean | string | null) => void;
  /** Leave this session behind and begin another. */
  fresh: () => void;
  /** Go on in this window. */
  resume: () => void;
};

/** The way to an address, without what only machines read. */
function shown(url: string) {
  try {
    const { host, pathname, protocol } = new URL(url);
    return {
      host: host.replace(/^www\./, ""),
      path: pathname === "/" ? "" : pathname,
      safe: protocol === "https:",
    };
  } catch {
    return null;
  }
}

function Address({ url }: { url: string }) {
  const address = shown(url);
  const Icon = address?.safe ? Lock : Globe;
  return (
    <p className="lv-address" title={url}>
      <Icon size={13} aria-hidden="true" />
      <span className="truncate">
        {address?.host ?? "Noch keine Seite"}
        <span className="subtle">{address?.path}</span>
      </span>
    </p>
  );
}

function AddressForm({
  url,
  onInput,
}: {
  url: string;
  onInput: (input: PersonInput) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <form
      className="lv-address-form"
      onSubmit={(event) => {
        event.preventDefault();
        const address = typed === null ? null : addressOf(typed);
        if (address) onInput({ do: "open", url: address });
        setTyped(null);
      }}
    >
      <button
        type="button"
        className="icon-btn icon-btn-sm"
        aria-label="Eine Seite zurück"
        onClick={() => onInput({ do: "back" })}
      >
        <ArrowLeft size={15} aria-hidden="true" />
      </button>
      <input
        className="lv-address-input"
        aria-label="Adresse"
        inputMode="url"
        enterKeyHint="go"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        value={typed ?? url.replace(/^https:\/\//, "")}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setTyped(event.target.value)}
        onBlur={() => setTyped(null)}
      />
    </form>
  );
}

type Place = { left: number; top: number; width: number; view: string };

/**
 * When a card needs room, the picture moves to its new place instead of
 * jumping there: from where it was, by transform alone.
 */
function Settling({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const last = useRef<Place | null>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    // Where the layout has it, whatever movement is still going on.
    const now: Place = {
      left: element.offsetLeft,
      top: element.offsetTop,
      width: element.offsetWidth,
      view: `${window.innerWidth}x${window.innerHeight}`,
    };
    const before = last.current;
    last.current = now;
    // A window that is being resized is followed at once.
    if (!before || before.view !== now.view || !now.width) return;
    const left = before.left - now.left;
    const top = before.top - now.top;
    if (Math.abs(before.width - now.width) + Math.abs(left + top) < 3) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const scale = before.width / now.width;
    element.animate(
      [
        { transform: `translate(${left}px, ${top}px) scale(${scale})` },
        { transform: "none" },
      ],
      { duration: 280, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    );
  });
  return (
    <div ref={box} className="lv-window">
      {children}
    </div>
  );
}

function Waiting({
  session,
  aside,
  busy,
  away,
  actions,
}: {
  session: Session;
  aside: Aside | null;
  busy: Busy;
  /** Why nothing can be done from here. */
  away: "elsewhere" | "gone" | null;
  actions: LiveActions;
}) {
  const { pending, result, end } = session;
  if (away)
    return (
      <div className="lv-card lv-plain" role="status">
        <p>
          {away === "gone"
            ? "Diese Sitzung ist nicht mehr erreichbar."
            : "Diese Sitzung läuft gerade in einem anderen Fenster."}
        </p>
        {away === "gone" ? (
          <Button variant="primary" onClick={() => window.location.reload()}>
            Seite neu laden
          </Button>
        ) : (
          <Button variant="primary" onClick={actions.resume}>
            Hier weitermachen
          </Button>
        )}
      </div>
    );
  if (end) return <EndCard text={end.text} />;
  if (aside?.type === "question")
    return (
      <PageQuestion
        key={aside.text}
        text={aside.text}
        onAnswer={(yes) => actions.answer(aside, yes)}
      />
    );
  if (aside?.type === "choices")
    return (
      <Choices
        options={aside.options}
        onPick={(option) => actions.answer(aside, option)}
      />
    );
  switch (pending?.type) {
    case "approval":
      return (
        <ApprovalCard
          key={pending.id}
          card={pending.card}
          busy={busy !== null}
          onDecide={(allowed) => actions.decide(pending.id, allowed)}
        />
      );
    case "question":
      return (
        <QuestionCard
          key={pending.id}
          text={pending.text}
          busy={busy !== null}
          onRetry={pending.retry ? () => actions.retry(pending.id) : undefined}
        />
      );
    case "handover":
      return (
        <HandoverCard
          key={pending.id}
          text={pending.text}
          busy={busy !== null}
          onTake={() => actions.control("person")}
        />
      );
  }
  return result ? <ResultCard result={result} /> : null;
}

const PLACEHOLDERS: Record<Session["state"], string> = {
  starting: "Noch etwas dazu?",
  acting: "Korrigieren oder ergänzen",
  waiting: "Antworten oder korrigieren",
  person: "",
  done: "Noch etwas?",
  ended: "",
};

export function LiveView({
  session,
  screen,
  draft,
  voice,
  aside,
  busy,
  notice,
  actions,
  onDraft,
}: {
  session: Session;
  screen: Screen;
  draft: string;
  voice: Voice;
  aside: Aside | null;
  busy: Busy;
  notice: string | null;
  actions: LiveActions;
  onDraft: (value: string) => void;
}) {
  const { state, pending } = session;
  const { frame, link } = screen;
  const person = state === "person";
  const over = state === "ended";
  const size = { width: session.width, height: session.height };
  const away = !over && (link === "elsewhere" || link === "gone") ? link : null;
  const asks = pending?.type === "approval" ? pending.at : null;
  // The one demo of the day has run: the next session needs a plan.
  const used = session.demo && session.endsAt !== null;
  return (
    <div
      className="ac lv"
      data-state={state}
      style={{ "--lv-ratio": size.width / size.height } as CSSProperties}
    >
      <TopBar
        title="Live"
        titleAs="p"
        status={
          session.demo ? (
            <Badge tone="accent">Demo von Osirus Live</Badge>
          ) : null
        }
      />
      <div className="lv-work">
        <section className="lv-main" aria-label="Cloud-Computer">
          <div className="lv-room">
            <Settling>
              <div className="lv-chrome">
                {person ? (
                  <AddressForm url={frame?.url ?? ""} onInput={actions.input} />
                ) : (
                  <Address url={frame?.url ?? ""} />
                )}
                <StateBadge state={state} />
              </div>
              <Stage
                key={session.id}
                size={size}
                frame={frame}
                act={screen.act}
                pointer={screen.pointer}
                asks={asks}
                alone={state === "acting" || state === "waiting"}
                label={
                  frame
                    ? `Bild des Cloud-Computers: ${frame.title || "ohne Titel"}`
                    : "Der Cloud-Computer startet"
                }
              >
                {frame ? null : (
                  <div className="lv-boot" aria-hidden="true">
                    <span className="lv-boot-mark" />
                  </div>
                )}
                {person ? (
                  <Hand
                    size={size}
                    field={frame?.field}
                    onInput={actions.input}
                  />
                ) : null}
              </Stage>
            </Settling>
          </div>
        </section>

        <aside className="lv-side" aria-label="Was gerade passiert">
          <h1 className="lv-goal wrap-anywhere">{session.goal}</h1>
          <Waiting
            session={session}
            aside={aside}
            busy={busy}
            away={away}
            actions={actions}
          />
          <Activity screen={screen} />
        </aside>

        <section className="lv-dock" aria-label="Eingreifen">
          {link === "lost" && !over ? (
            <p className="lv-line" role="status">
              Die Verbindung ist kurz weg. Sie kommt gleich wieder.
            </p>
          ) : notice ? (
            <p className="lv-line lv-line-warning" role="alert">
              {notice}
            </p>
          ) : null}
          {person ? (
            <HandKeys field={frame?.field} onInput={actions.input} />
          ) : over ? null : (
            <Box
              small
              value={draft}
              label="Nachricht an Osirus"
              placeholder={PLACEHOLDERS[state]}
              send="Senden"
              voice={voice}
              disabled={busy === "say" || away !== null}
              onChange={onDraft}
              onSend={actions.say}
            />
          )}
          <div className="lv-controls">
            {(over || state === "done") && used ? (
              <ButtonLink
                size="lg"
                variant="primary"
                href={"/app/settings#plan-heading" as Route}
              >
                Pläne ansehen
              </ButtonLink>
            ) : over || state === "done" ? (
              <Button
                size="lg"
                variant="primary"
                icon={Plus}
                disabled={busy !== null}
                onClick={actions.fresh}
              >
                Neue Aufgabe
              </Button>
            ) : person ? (
              <Button
                size="lg"
                variant="primary"
                icon={Undo2}
                disabled={busy !== null}
                onClick={() => actions.control("osirus")}
              >
                Weiter mit Osirus
              </Button>
            ) : (
              <Button
                size="lg"
                icon={HandIcon}
                disabled={
                  busy !== null || state === "starting" || away !== null
                }
                onClick={() => actions.control("person")}
              >
                Ich übernehme
              </Button>
            )}
            {over ? null : (
              <Button
                size="lg"
                variant="danger-quiet"
                icon={Square}
                disabled={busy === "stop"}
                onClick={actions.stop}
              >
                {busy === "stop"
                  ? "Wird beendet"
                  : state === "done"
                    ? "Beenden"
                    : "Stopp"}
              </Button>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
