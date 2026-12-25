"use client";

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { PersonInput } from "@/lib/live/action";
import type { Frame, InputAnswer, LiveView as Session } from "@/lib/live/view";
import { useVoice } from "../bots/use-voice";
import { notifyUsage } from "../motion/quota-bars";
import { TopBar } from "../shell/top-bar";
import { Badge } from "../ui/badge";
import type { Voice } from "./box";
import { createHand } from "./hand-queue";
import { follow, post, type Answer } from "./line";
import { LiveView, type Aside, type Busy, type LiveActions } from "./live-view";
import { EMPTY, reduceScreen } from "./screen-state";
import { spokenOrder } from "./spoken";
import { Start, type LiveAccess } from "./start";

/** Rests, but not when the network is back or the page is looked at again. */
const rest = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const over = () => {
      clearTimeout(timer);
      window.removeEventListener("online", over);
      document.removeEventListener("visibilitychange", seen);
      signal.removeEventListener("abort", over);
      done();
    };
    const seen = () => {
      if (!document.hidden) over();
    };
    const timer = setTimeout(over, ms);
    window.addEventListener("online", over);
    document.addEventListener("visibilitychange", seen);
    signal.addEventListener("abort", over);
  });

const upright = () =>
  window.innerWidth < 768 && window.innerHeight > window.innerWidth;

export function LiveScreen({
  access,
  session: known,
}: {
  access: LiveAccess;
  /** A session that is still open. */
  session: Session | null;
}) {
  const [screen, dispatch] = useReducer(reduceScreen, {
    ...EMPTY,
    session: known,
  });
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<Busy | "start">(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [aside, setAside] = useState<Aside | null>(null);
  /** Raised to follow the session again in this window. */
  const [turn, setTurn] = useState(0);
  const { session } = screen;
  const id = session?.id ?? null;
  const state = session?.state ?? null;
  const over = state === "ended";

  // What handlers outside of a render need to know of the screen.
  const latest = useRef({ screen, draft });
  useEffect(() => {
    latest.current = { screen, draft };
  });

  useEffect(() => {
    if (!id || over) return;
    const leave = new AbortController();
    void follow(id, {
      event: (event) => dispatch({ type: "event", event }),
      link: (link) => dispatch({ type: "link", link }),
      signal: leave.signal,
      rest,
    });
    return () => leave.abort();
  }, [id, over, turn]);

  useEffect(() => {
    if (state === "waiting" || state === "done" || state === "ended")
      notifyUsage();
    if (state !== "waiting") return;
    // Somebody who looks at another tab sees that it is their turn.
    const title = document.title;
    document.title = "Wartet auf dich · Osirus Live";
    return () => {
      document.title = title;
    };
  }, [state]);

  /** One request; what it answers about the session is shown at once. */
  const ask = useCallback(
    async <T extends { session?: Session; frame?: Frame | null }>(
      path: string,
      body: unknown,
      waiting: Busy | "start",
    ): Promise<Answer<T>> => {
      setBusy(waiting);
      setNotice(null);
      const answer = await post<T>(path, body);
      setBusy((now) => (now === waiting ? null : now));
      const { session: next, frame } = answer.ok
        ? answer.body
        : { session: answer.refusal.session, frame: null };
      if (next) dispatch({ type: "session", session: next });
      if (frame) dispatch({ type: "frame", frame });
      // With a session in the answer the screen itself says what holds now.
      if (!answer.ok && !next) setNotice(answer.message);
      return answer;
    },
    [],
  );

  const start = async () => {
    const goal = draft.trim();
    const answer = await ask(
      "",
      { goal, shape: upright() ? "tall" : "wide" },
      "start",
    );
    if (answer.ok) setDraft("");
    else if (answer.refusal.session)
      setNotice("Diese Sitzung war noch offen. Deine Aufgabe steht im Feld.");
  };

  const say = useCallback(
    async (words: string) => {
      const text = words.trim();
      if (!id || !text) return;
      setDraft("");
      const answer = await ask(`/${id}/say`, { text }, "say");
      if (!answer.ok) setDraft(text);
    },
    [ask, id],
  );

  const control = useCallback(
    (holder: "person" | "osirus") => {
      setAside(null);
      if (id) void ask(`/${id}/control`, { holder }, "control");
    },
    [ask, id],
  );
  const stop = useCallback(() => {
    setAside(null);
    if (id) void ask(`/${id}/stop`, {}, "stop");
  }, [ask, id]);

  const hand = useRef<ReturnType<typeof createHand> | null>(null);
  useEffect(() => {
    if (!id) return;
    const mine = createHand(async (input: PersonInput) => {
      const answer = await post<InputAnswer>(`/${id}/input`, {
        input,
        known: latest.current.screen.frame?.hash,
      });
      if (!answer.ok) {
        // The controls are no longer in this hand: the stream says why.
        if (![409, 410].includes(answer.status)) setNotice(answer.message);
        return false;
      }
      const { frame, asked, choices, problem } = answer.body;
      if (frame) dispatch({ type: "frame", frame });
      setNotice(problem);
      setAside(
        asked
          ? { type: "question", text: asked, input }
          : choices?.length && input.do === "click"
            ? {
                type: "choices",
                options: choices,
                at: { x: input.x, y: input.y },
              }
            : null,
      );
      return !asked && !choices && !problem;
    });
    hand.current = mine;
    return () => {
      mine.clear();
      hand.current = null;
    };
  }, [id]);
  useEffect(() => {
    if (state !== "person") hand.current?.clear();
  }, [state]);

  const heard = useCallback(
    (words: string, final: boolean) => {
      const now = latest.current.screen.session;
      if (!now) return setDraft(words);
      // The end of a "Stopp" that has been obeyed already.
      if (now.state === "ended") return;
      const order = spokenOrder(words);
      const person = now.state === "person";
      // "Stopp" counts as soon as it is recognised.
      if (order === "stop") return stop();
      setDraft(words);
      if (!final) return;
      if (order === "take" && !person) {
        setDraft("");
        return control("person");
      }
      if (order === "give" && person) {
        setDraft("");
        return control("osirus");
      }
      if (order === "yes" && now.pending?.type === "approval") {
        setDraft("");
        return setNotice("Eine Freigabe gibst du mit einem Klick.");
      }
      if (!person) void say(words);
    },
    [control, say, stop],
  );
  const speech = useVoice(heard);
  const voice: Voice = {
    possible: speech.dictation,
    listening: speech.listening,
    toggle: () => (speech.listening ? speech.stopListening() : speech.listen()),
  };

  const actions: LiveActions = {
    say: () => void say(draft),
    stop,
    control,
    decide: (pending, allowed) =>
      void ask(`/${id}/approval`, { id: pending, allowed }, "decision"),
    retry: (pending) => void ask(`/${id}/say`, { retry: pending }, "decision"),
    input: (input) => {
      setAside(null);
      hand.current?.push(input);
    },
    answer: (question, answer) => {
      setAside(null);
      if (question.type === "choices") {
        if (typeof answer === "string")
          hand.current?.push({ do: "select", ...question.at, option: answer });
      } else if (answer === true) {
        const { input, text } = question;
        const before = "accept" in input ? (input.accept ?? []) : [];
        if (input.do === "click" || input.do === "key" || input.do === "select")
          hand.current?.push({ ...input, accept: [...before, text].slice(-5) });
      }
    },
    fresh: async () => {
      speech.stopListening();
      setAside(null);
      setNotice(null);
      if (id && !over) {
        // One computer at a time: the old one goes before a new one starts.
        setBusy("stop");
        await post(`/${id}/stop`, {});
        setBusy(null);
      }
      dispatch({ type: "clear" });
    },
    resume: () => setTurn((now) => now + 1),
  };

  if (!session)
    return (
      <div className="ac lv">
        <TopBar
          title="Live"
          titleAs="p"
          status={
            access.demo ? (
              <Badge tone="accent">Demo von Osirus Live</Badge>
            ) : null
          }
        />
        <Start
          access={access}
          goal={draft}
          voice={voice}
          busy={busy === "start"}
          notice={notice ?? speech.error}
          onGoal={setDraft}
          onStart={() => void start()}
        />
      </div>
    );
  return (
    <LiveView
      session={session}
      screen={screen}
      draft={draft}
      voice={voice}
      aside={aside}
      busy={busy === "start" ? null : busy}
      notice={notice ?? speech.error}
      actions={actions}
      onDraft={setDraft}
    />
  );
}
