import { createElement, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/app/live",
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}));
vi.mock("@/app/app/actions", () => ({ completeTour: async () => undefined }));

import {
  LIVE_APPROVAL,
  LIVE_FRAMES,
  LIVE_GOAL,
  LIVE_SCENES,
  liveSession,
} from "../src/app/ui-fixtures/live-data";
import { shellFixture } from "../src/app/ui-fixtures/fixtures";
import {
  leftSentence,
  nowSentence,
  STATES,
} from "../src/components/live/activity";
import {
  LiveView,
  type Aside,
  type LiveActions,
} from "../src/components/live/live-view";
import { EMPTY, type Screen } from "../src/components/live/screen-state";
import { Start, type LiveAccess } from "../src/components/live/start";
import { AppShell } from "../src/components/shell/app-shell";
import type { LiveState, LiveView as Session } from "../src/lib/live/view";

// What a person sees of a live session, as the server would send it.

const nothing = () => undefined;
const ACTIONS: LiveActions = {
  say: nothing,
  stop: nothing,
  control: nothing,
  decide: nothing,
  retry: nothing,
  input: nothing,
  answer: nothing,
  fresh: nothing,
  resume: nothing,
};
const voice = (possible: boolean) => ({
  possible,
  listening: false,
  toggle: nothing,
});

const inShell = (page: ReactElement) =>
  renderToStaticMarkup(
    createElement(
      AppShell,
      { data: shellFixture() } as ComponentProps<typeof AppShell>,
      page,
    ),
  );
/** The part of the page that belongs to Osirus Live. */
const live = (page: ReactElement) => {
  const html = inShell(page);
  return html.slice(html.indexOf('class="ac lv"') - 5);
};

function view(
  over: Partial<Session>,
  screen: Partial<Screen> = {},
  props: { aside?: Aside; speech?: boolean; notice?: string } = {},
) {
  const session = liveSession(over);
  return live(
    createElement(LiveView, {
      session,
      screen: {
        ...EMPTY,
        link: "open",
        frame: LIVE_FRAMES.start,
        ...screen,
        session,
      },
      draft: "",
      voice: voice(props.speech ?? true),
      aside: props.aside ?? null,
      busy: null,
      notice: props.notice ?? null,
      actions: ACTIONS,
      onDraft: nothing,
    }),
  );
}
const start = (access: Partial<LiveAccess>, speech = true, goal = "") =>
  renderToStaticMarkup(
    createElement(Start, {
      access: {
        demo: false,
        steps: 60,
        minutes: 15,
        again: null,
        ownKey: false,
        ...access,
      },
      goal,
      voice: voice(speech),
      busy: false,
      notice: null,
      onGoal: nothing,
      onStart: nothing,
    }),
  );

const words = (html: string) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
/** The opening tags of all buttons that carry this label. */
const buttons = (html: string, label: string) =>
  [...html.matchAll(/(<button[^>]*>)(.*?)<\/button>/gs)]
    .filter(([, tag, inner]) => words(inner) === label || tag.includes(label))
    .map(([, tag]) => tag);

describe("the approval on the screen", () => {
  const waiting = { state: "waiting" as const, pending: LIVE_APPROVAL };

  it("shows the exact action, its page and what would be sent", () => {
    const text = words(view(waiting));

    expect(text).toContain("Klick auf „Nachricht senden“");
    expect(text).toContain("Osirus würde damit etwas abschicken.");
    expect(text).toContain("bibliothek-lindenau.example");
    expect(text).toContain("E-Mail baerbel@example.com");
    expect(text).toContain("muss ich einen Platz reservieren?");
  });

  it("cannot be answered by a tap that was meant for something else", () => {
    const html = view(waiting);

    // Both answers become active only a moment after the card has appeared.
    for (const answer of ["Ablehnen", "Freigeben"]) {
      expect(buttons(html, answer)).toHaveLength(1);
      expect(buttons(html, answer)[0]).toMatch(/\sdisabled/);
    }
  });

  it("marks the element it is about in the picture", () => {
    expect(view(waiting)).toMatch(/lv-outline lv-outline-asks/);
    expect(view({ state: "acting" })).not.toContain("lv-outline-asks");
  });

  it("shows the words of a page as words, never as a part of our page", () => {
    const html = view({
      ...waiting,
      pending: {
        ...LIVE_APPROVAL,
        type: "approval",
        at: null,
        card: {
          deed: "Klick auf „<b>Gratis</b>“",
          outcome: "",
          page: "<img src=x onerror=alert(1)>",
          beside: null,
          recipient: "fremd.example",
          fields: [{ label: "<script>", value: "</dd><button>Freigeben" }],
        },
      },
    });

    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<script>");
    expect(buttons(html, "Freigeben")).toHaveLength(1);
    expect(words(html)).toContain("Geht an fremd.example");
  });
});

describe("who holds the controls", () => {
  it.each(Object.entries(STATES))(
    "says in words what the state %s means",
    (state, { label }) => {
      const html = view({ state: state as LiveState });

      expect(html).toContain(`data-state="${state}"`);
      expect(words(html)).toContain(label);
    },
  );

  it("takes clicks on the picture only while the person has the controls", () => {
    const acting = view({ state: "acting" });
    const person = view({ state: "person" });

    expect(acting).not.toContain('class="lv-hand"');
    expect(buttons(acting, "Ich übernehme")).toHaveLength(1);
    expect(person).toContain('class="lv-hand"');
    expect(buttons(person, "Weiter mit Osirus")).toHaveLength(1);
    // Nobody can talk to Osirus and hold the controls at the same time.
    expect(person).not.toContain("Nachricht an Osirus");
  });

  it("hides what the person types into a password field", () => {
    const field = (html: string) =>
      html.match(/<input[^>]*in das Feld tippen"[^>]*>/)?.[0];

    const secret = view({ state: "person" }, { frame: LIVE_FRAMES.signin });
    const plain = view({ state: "person" }, { frame: LIVE_FRAMES.start });

    expect(field(secret)).toContain('type="password"');
    expect(words(secret)).toContain("Osirus speichert es nicht.");
    expect(field(plain)).toContain('type="text"');
  });

  it("hides the pointer of Osirus while the person has the controls", () => {
    const at = { x: 100, y: 100, box: null, ms: 0 };

    expect(view({ state: "acting" }, { pointer: at })).toContain("lv-over-on");
    expect(view({ state: "person" }, { pointer: at })).not.toContain(
      "lv-over-on",
    );
  });

  it("lets nobody steer from here while another window does", () => {
    const html = view({ state: "acting" }, { link: "elsewhere" });

    expect(words(html)).toContain("läuft gerade in einem anderen Fenster");
    expect(buttons(html, "Hier weitermachen")).toHaveLength(1);
    expect(buttons(html, "Ich übernehme")[0]).toMatch(/\sdisabled/);
    // Stopping is possible from everywhere.
    expect(buttons(html, "Stopp")[0]).not.toMatch(/\sdisabled/);
  });
});

describe("what else the person reads", () => {
  it("does not pretend to work on a session that cannot be reached", () => {
    const html = view({ state: "acting" }, { link: "gone" });

    expect(words(html)).toContain("Diese Sitzung ist nicht mehr erreichbar.");
    expect(buttons(html, "Seite neu laden")).toHaveLength(1);
    expect(buttons(html, "Hier weitermachen")).toHaveLength(0);
    expect(buttons(html, "Ich übernehme")[0]).toMatch(/\sdisabled/);
  });

  it("has the last picture in the page itself and says what it shows", () => {
    const html = view({ state: "acting" });

    expect(html).toContain("data:image/jpeg;base64,");
    expect(html).toContain(
      'aria-label="Bild des Cloud-Computers: Stadtbibliothek Lindenau"',
    );
  });

  it("leaves out the microphone where no speech can be recognised", () => {
    expect(view({}, {}, { speech: true })).toContain('aria-label="Sprechen"');

    const html = view({}, {}, { speech: false });

    expect(html).not.toContain('aria-label="Sprechen"');
    expect(html).toContain('aria-label="Nachricht an Osirus"');
    expect(start({}, false)).not.toContain('aria-label="Sprechen"');
    expect(start({}, false)).toContain('aria-label="Aufgabe"');
  });

  it("passes on what the page asks after the person's own click", () => {
    const html = view(
      { state: "person" },
      {},
      {
        aside: {
          type: "question",
          text: "Wirklich löschen?",
          input: { do: "click", x: 1, y: 1 },
        },
      },
    );

    expect(words(html)).toContain("Die Seite fragt Wirklich löschen?");
    expect(buttons(html, "Ja")).toHaveLength(1);
    expect(buttons(html, "Nein")).toHaveLength(1);
  });

  it("keeps the picture of an ended session and says why it ended", () => {
    const html = view({
      state: "ended",
      end: { reason: "time", text: "Die Zeit dieser Sitzung ist um." },
    });

    expect(words(html)).toContain("Die Zeit dieser Sitzung ist um.");
    expect(html).toContain("data:image/jpeg;base64,");
    expect(buttons(html, "Neue Aufgabe")).toHaveLength(1);
    expect(buttons(html, "Stopp")).toHaveLength(0);
  });

  it("offers a new try, not an answer, when Osirus could not think", () => {
    const question = {
      id: "q1",
      type: "question" as const,
      text: "Osirus ist gerade nicht erreichbar.",
    };

    const failed = view({
      state: "waiting",
      pending: { ...question, retry: true },
    });
    const asked = view({ state: "waiting", pending: question });

    expect(buttons(failed, "Noch einmal versuchen")).toHaveLength(1);
    expect(buttons(asked, "Noch einmal versuchen")).toHaveLength(0);
    expect(words(asked)).toContain("Antworte unten im Feld.");
  });

  it("shows the result and the way to the page it came from", () => {
    const html = view({
      state: "done",
      result: { text: "Samstag bis 16 Uhr.", url: "https://b.example/a" },
    });

    expect(words(html)).toContain("Samstag bis 16 Uhr.");
    expect(html).toMatch(
      /<a[^>]*href="https:\/\/b\.example\/a"[^>]*rel="noopener noreferrer"/,
    );
  });

  it("does not say the step of this moment twice", () => {
    const { session, ...screen } = LIVE_SCENES["live-acting"];
    const text = words(view(session, screen));

    expect(text.split("Klickt auf „Frage stellen“")).toHaveLength(2);
    expect(text).toContain("Bisher Blättert nach unten Öffnet");
    expect(text).toContain(LIVE_GOAL);
  });

  it("counts down in plain words", () => {
    const now = Date.parse("2026-12-24T10:00:00Z");
    const left = (seconds: number) =>
      leftSentence(new Date(now + seconds * 1000).toISOString(), now);

    expect(left(14.6 * 60)).toBe("noch 15 Minuten");
    expect(left(42)).toBe("noch 50 Sekunden");
    expect(left(-1)).toBe("Zeit ist um");
    // Before the first picture the time has not begun.
    expect(leftSentence(null, now)).toBeNull();
  });

  it("says what is going on before the first step", () => {
    const at = (state: LiveState, starting: string | null = null) =>
      nowSentence({
        ...EMPTY,
        starting,
        session: liveSession({ state, log: [] }),
      });

    expect(at("starting")).toBe("Dein Cloud-Computer wird vorbereitet.");
    expect(at("starting", "Der Browser öffnet sich.")).toBe(
      "Der Browser öffnet sich.",
    );
    expect(at("acting")).toBe("Überlegt den ersten Schritt");
  });
});

describe("the demo and the plans", () => {
  it("calls the free session a demo of Osirus Live, before and during it", () => {
    const text = words(start({ demo: true, steps: 15, minutes: 4 }));

    expect(text).toContain("Demo");
    expect(text).toContain("eine Sitzung in 24 Stunden");
    expect(text).toContain("bis zu 15 Schritte in 4 Minuten");
    expect(words(view({ demo: true }))).toContain("Demo von Osirus Live");
    expect(words(view({ demo: false }))).not.toContain("Demo");
  });

  it("says when the next demo is possible and starts none before", () => {
    const goal = "Finde eine Tasse";
    const html = start({ demo: true, again: "Freitag, 14:30" }, true, goal);

    expect(words(html)).toContain(
      "Deine nächste Demo von Osirus Live geht ab Freitag, 14:30 Uhr.",
    );
    expect(buttons(html, "Starten")[0]).toMatch(/\sdisabled/);
    expect(
      buttons(start({ demo: true }, true, goal), "Starten")[0],
    ).not.toMatch(/\sdisabled/);
    // No ideas for something that cannot be started.
    expect(words(start({ demo: true, again: "Freitag, 14:30" }))).not.toContain(
      "Preise vergleichen",
    );
    expect(words(start({ demo: true }))).toContain("Preise vergleichen");
  });

  it("shows the plans, not a new task, after the demo", () => {
    const over = {
      state: "ended" as const,
      demo: true,
      endsAt: "2026-12-24T10:00:00Z",
      end: { reason: "steps" as const, text: "Die Demo ist um." },
    };

    expect(words(view(over))).toContain("Pläne ansehen");
    expect(buttons(view(over), "Neue Aufgabe")).toHaveLength(0);
    // A demo whose computer never started does not count.
    expect(
      buttons(view({ ...over, endsAt: null }), "Neue Aufgabe"),
    ).toHaveLength(1);
  });

  it("tells people on a plan what their own key changes", () => {
    expect(words(start({ ownKey: true }))).toContain(
      "Dein eigener Schlüssel kommt zuerst.",
    );
    expect(start({ ownKey: false })).toContain('href="/app/settings/keys"');
    expect(start({ demo: true })).not.toContain('href="/app/settings/keys"');
  });

  it("has the tab Live right after Bots", () => {
    const html = inShell(createElement("p", null, "Inhalt"));
    const nav = html.slice(html.indexOf("Hauptnavigation"));
    const hrefs = [...nav.matchAll(/href="(\/app[^"]*)"/g)].map(([, to]) => to);

    expect(hrefs[hrefs.indexOf("/app/agents") + 1]).toBe("/app/live");
    expect(nav).toMatch(
      /aria-current="page"[^>]*href="\/app\/live"|href="\/app\/live"[^>]*aria-current="page"/,
    );
  });
});
