import type { Screen, Shown } from "@/components/live/screen-state";
import type { LiveView, Mark } from "@/lib/live/view";
import {
  DONE_PICTURE,
  FORM_PICTURE,
  SIGNIN_PICTURE,
  START_PICTURE,
} from "./live-pictures";

// Fixture only: one task on a made-up library page, in the states a session of
// Osirus Live goes through. The browser journeys tell the same story.

export const LIVE_SESSION = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
export const LIVE_GOAL =
  "Frag die Stadtbibliothek Lindenau, ob der Lesesaal am Samstagnachmittag offen ist";

const mark = (
  left: number,
  top: number,
  width: number,
  height: number,
): Mark => ({
  x: left + width / 2,
  y: top + height / 2,
  box: { left, top, width, height },
});
/** Where things are on the pictures, in pixels of the cloud computer. */
export const LIVE_MARKS = {
  ask: mark(48, 376, 166, 50),
  send: mark(48, 462, 206, 50),
  password: mark(334, 378, 356, 48),
};

const SITE = "https://www.bibliothek-lindenau.example";
const shown = (
  image: string,
  hash: string,
  path: string,
  title: string,
  field: Shown["field"] = null,
): Shown => ({ image, hash, shot: 1, url: SITE + path, title, field });

export const LIVE_FRAMES = {
  start: shown(START_PICTURE, "start", "/", "Stadtbibliothek Lindenau"),
  form: shown(FORM_PICTURE, "form", "/kontakt", "Frage an die Bibliothek"),
  signin: shown(SIGNIN_PICTURE, "signin", "/konto", "Mit Ausweis anmelden", {
    secret: true,
    multiline: false,
  }),
  done: shown(DONE_PICTURE, "done", "/kontakt/danke", "Danke"),
};

const said = (...texts: string[]): LiveView["log"] =>
  texts.map((text) => ({
    by: text.startsWith("Du") ? "person" : "osirus",
    text,
  }));
const LOOKED = [
  "Öffnet bibliothek-lindenau.example",
  "Blättert nach unten",
  "Klickt auf „Frage stellen“",
];
const WRITTEN = [
  ...LOOKED,
  "Schreibt „Bärbel Beispiel“ in das Feld „Name“",
  "Schreibt „baerbel@example.com“ in das Feld „E-Mail“",
  "Schreibt „Guten Tag, ist der Lesesaal am Samstagnachmittag offen, und mus…“ in das Feld „Nachricht“",
];

export const liveSession = (over: Partial<LiveView> = {}): LiveView => ({
  id: LIVE_SESSION,
  goal: LIVE_GOAL,
  demo: false,
  width: 1024,
  height: 640,
  state: "acting",
  revision: 1,
  steps: 3,
  maxSteps: 60,
  endsAt: null,
  pending: null,
  result: null,
  end: null,
  log: said(...LOOKED),
  ...over,
});

export const LIVE_APPROVAL: NonNullable<LiveView["pending"]> = {
  id: "0b9c8d7e-6f5a-4b3c-9d2e-1f0a9b8c7d6e",
  type: "approval",
  card: {
    deed: "Klick auf „Nachricht senden“",
    outcome: "Osirus würde damit etwas abschicken.",
    page: "Frage an die Bibliothek · bibliothek-lindenau.example",
    beside: null,
    recipient: null,
    fields: [
      { label: "Name", value: "Bärbel Beispiel" },
      { label: "E-Mail", value: "baerbel@example.com" },
      {
        label: "Nachricht",
        value:
          "Guten Tag, ist der Lesesaal am Samstagnachmittag offen, und muss ich einen Platz reservieren? Viele Grüße",
      },
    ],
  },
  at: LIVE_MARKS.send,
};

type Scene = Screen & { session: LiveView };
const scene = (
  frame: Shown,
  at: Mark | null,
  over: Partial<LiveView>,
): Scene => ({
  session: liveSession(over),
  starting: null,
  thinking: false,
  act: null,
  pointer: at && { ...at, ms: 0 },
  frame,
  streamed: { hash: frame.hash, image: frame.image },
  link: "open",
});

export const LIVE_SCENES = {
  "live-acting": {
    ...scene(LIVE_FRAMES.start, LIVE_MARKS.ask, {}),
    act: {
      id: 3,
      kind: "click",
      text: "Klickt auf „Frage stellen“",
      at: LIVE_MARKS.ask,
    },
  },
  "live-approval": scene(LIVE_FRAMES.form, LIVE_MARKS.send, {
    state: "waiting",
    steps: 7,
    pending: LIVE_APPROVAL,
    log: said(...WRITTEN),
  }),
  "live-control": scene(LIVE_FRAMES.signin, null, {
    state: "person",
    steps: 5,
    log: said(...LOOKED, "Klickt auf „Anmelden“", "Du hast übernommen."),
  }),
  "live-done": scene(LIVE_FRAMES.done, null, {
    state: "done",
    steps: 9,
    result: {
      text: "Deine Frage ist bei der Bibliothek angekommen. Die Antwort kommt an baerbel@example.com, meistens am selben Tag.",
      url: LIVE_FRAMES.done.url,
    },
    log: said(
      ...WRITTEN,
      "Du hast freigegeben: Klick auf „Nachricht senden“",
      "Klickt auf „Nachricht senden“",
    ),
  }),
} satisfies Record<string, Scene>;
