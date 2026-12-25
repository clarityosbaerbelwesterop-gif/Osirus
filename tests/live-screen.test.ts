import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addressOf,
  createHand,
  enqueue,
  textInputs,
} from "../src/components/live/hand-queue";
import { follow, post, readEvents, retryMs } from "../src/components/live/line";
import {
  EMPTY,
  glideMs,
  reduceScreen,
  type Screen,
  type ScreenAction,
} from "../src/components/live/screen-state";
import { spokenOrder } from "../src/components/live/spoken";
import type { PersonInput } from "../src/lib/live/action";
import type { Frame, LiveEvent, LiveView } from "../src/lib/live/view";

// What the screen of a live session knows and in which order it believes it.

const session = (over: Partial<LiveView> = {}): LiveView => ({
  id: "s1",
  goal: "Finde eine Tasse",
  demo: false,
  width: 1024,
  height: 640,
  state: "acting",
  revision: 1,
  steps: 0,
  maxSteps: 60,
  endsAt: null,
  pending: null,
  result: null,
  end: null,
  log: [],
  ...over,
});
const frame = (hash: string, shot: number, image: string | null = hash) =>
  ({
    image,
    hash,
    shot,
    url: `https://laden.example/${hash}`,
    title: hash,
    field: null,
  }) satisfies Frame;
const play = (...actions: ScreenAction[]) =>
  actions.reduce<Screen>(reduceScreen, EMPTY);
const said = (event: LiveEvent): ScreenAction => ({ type: "event", event });
const streamed = (picture: Frame) => said({ type: "frame", ...picture });
const answered = (picture: Frame): ScreenAction => ({
  type: "frame",
  frame: picture,
});
const now = (over?: Partial<LiveView>): ScreenAction => ({
  type: "session",
  session: session(over),
});

describe("the order of what the screen hears", () => {
  it.each([
    ["an earlier word of the person", { revision: 2 }, { revision: 1 }],
    ["fewer steps", { steps: 4 }, { steps: 3 }],
    ["a session going on after its end", { state: "ended" }, {}],
  ] as [string, Partial<LiveView>, Partial<LiveView>][])(
    "does not believe %s",
    (_name, known, late) => {
      const screen = play(now(known), now(late));

      expect(screen.session).toEqual(session(known));
    },
  );

  it("starts afresh with another session", () => {
    const screen = play(
      now(),
      streamed(frame("a", 9)),
      now({ id: "s2", state: "starting" }),
    );

    expect(screen).toMatchObject({ frame: null, session: { id: "s2" } });
  });

  it("never lets an earlier picture replace a later one", () => {
    const screen = play(
      now({ state: "person" }),
      streamed(frame("a", 1)),
      answered(frame("c", 3)),
      streamed(frame("b", 2)),
    );

    expect(screen.frame).toMatchObject({ hash: "c", image: "c" });
  });

  it("knows which picture 'the same as before' means to the stream", () => {
    const screen = play(
      now({ state: "person" }),
      streamed(frame("a", 1)),
      answered(frame("b", 2)),
      // The menu has closed by itself: the stream sees its last picture again.
      streamed(frame("a", 3, null)),
    );

    expect(screen.frame).toMatchObject({ hash: "a", image: "a", shot: 3 });
  });

  it("keeps the picture when the answer to a click shows nothing new", () => {
    const screen = play(
      now({ state: "person" }),
      streamed(frame("a", 1)),
      answered({ ...frame("a", 2, null), title: "Neu" }),
    );

    expect(screen.frame).toMatchObject({ image: "a", title: "Neu" });
  });

  it("stops thinking as soon as something else happens", () => {
    const thinking = play(now(), said({ type: "thinking" }));
    const act = said({
      type: "act",
      id: 1,
      kind: "wait",
      text: "Wartet",
      at: null,
    });

    expect(thinking.thinking).toBe(true);
    expect(reduceScreen(thinking, act).thinking).toBe(false);
    expect(
      reduceScreen(thinking, now({ revision: 2, state: "waiting" })).thinking,
    ).toBe(false);
  });
});

describe("the pointer of Osirus", () => {
  const at = (x: number, y: number) => ({ x, y, box: null });
  const click = (id: number, x: number, y: number) =>
    said({ type: "act", id, kind: "click", text: "Klickt", at: at(x, y) });

  it("goes to every click and stays there when a step has no place", () => {
    const screen = play(
      now(),
      click(1, 100, 100),
      said({ type: "act", id: 2, kind: "key", text: "Drückt", at: null }),
    );

    expect(screen.pointer).toMatchObject({ x: 100, y: 100 });
    expect(screen.act?.id).toBe(2);
  });

  it("waits at the element the person is asked about", () => {
    const pending = {
      id: "p1",
      type: "approval" as const,
      at: at(500, 300),
      card: {
        deed: "Klick auf „Absenden“",
        outcome: "",
        page: "",
        beside: null,
        recipient: null,
        fields: [],
      },
    };

    const screen = play(
      now(),
      click(1, 100, 100),
      now({ state: "waiting", revision: 2, pending }),
    );

    expect(screen.pointer).toMatchObject({ x: 500, y: 300 });
    // The same card again does not send it off once more.
    const again = reduceScreen(
      screen,
      now({ state: "waiting", revision: 2, pending }),
    );
    expect(again.pointer).toBe(screen.pointer);
  });

  it("takes longer for a longer way, and never long", () => {
    const size = { width: 1000, height: 600 };
    const from = { x: 0, y: 0 };

    const near = glideMs(from, { x: 40, y: 0 }, size);
    const far = glideMs(from, { x: 1000, y: 600 }, size);

    expect(glideMs(from, from, size)).toBe(0);
    expect(near).toBeGreaterThanOrEqual(180);
    expect(near).toBeLessThan(far);
    expect(far).toBeLessThanOrEqual(480);
  });
});

describe("the hand of the person", () => {
  const text = (value: string): PersonInput => ({ do: "text", text: value });
  const wheel = (delta: number): PersonInput => ({
    do: "scroll",
    x: 1,
    y: 1,
    delta,
  });
  const enter: PersonInput = { do: "key", key: "Enter" };
  const all = (...inputs: PersonInput[]) =>
    inputs.reduce<PersonInput[]>(enqueue, []);

  it("puts letters together, but not across a key", () => {
    expect(all(text("H"), text("i"), enter, text("x"))).toEqual([
      text("Hi"),
      enter,
      text("x"),
    ]);
  });

  it("adds up the turns of the wheel, up to what the computer takes", () => {
    expect(all(wheel(300), wheel(200))).toEqual([wheel(500)]);
    expect(all(wheel(1900), wheel(1900))).toEqual([wheel(2000)]);
  });

  it("does not pile up keys while the line is slow", () => {
    expect(
      all(...Array.from({ length: 90 }, () => enter)).length,
    ).toBeLessThanOrEqual(40);
  });

  it("does one thing after the other", async () => {
    const seen: string[] = [];
    const open: (() => void)[] = [];
    const hand = createHand((input) => {
      seen.push(JSON.stringify(input));
      return new Promise((done) => open.push(() => done(true)));
    });

    hand.push(text("a"));
    hand.push(text("b"));
    hand.push(text("c"));
    const first = [...seen];
    open.shift()!();
    await vi.waitFor(() => expect(seen).toHaveLength(2));

    expect(first).toEqual([JSON.stringify(text("a"))]);
    expect(seen[1]).toBe(JSON.stringify(text("bc")));
  });

  it("forgets what was meant for a page that now asks something", async () => {
    const seen: PersonInput[] = [];
    let first: (goOn: boolean) => void = () => undefined;
    const hand = createHand((input) => {
      seen.push(input);
      return new Promise((done) => (first = done));
    });
    hand.push(enter);
    hand.push(text("zu spät"));

    first(false);
    await Promise.resolve();
    hand.push(wheel(5));
    await vi.waitFor(() => expect(seen).toHaveLength(2));

    expect(seen).toEqual([enter, wheel(5)]);
  });

  it("splits a long text without cutting a letter in two", () => {
    const long = "ä🙂".repeat(1500);

    const pieces = textInputs(long);

    const texts = pieces.map((piece) =>
      piece.do === "text" ? piece.text : "",
    );
    expect(texts.join("")).toBe(long);
    expect(Math.max(...texts.map((piece) => piece.length))).toBeLessThanOrEqual(
      2000,
    );
  });

  it.each([
    ["https://laden.example/a?b=1", "https://laden.example/a?b=1"],
    ["laden.example", "https://laden.example"],
    [" laden.example/a ", "https://laden.example/a"],
    ["blaue tasse", "https://www.bing.com/search?q=blaue%20tasse"],
    [
      "javascript:alert(1)",
      "https://www.bing.com/search?q=javascript%3Aalert(1)",
    ],
    ["  ", null],
  ])("takes %j as an address or a search", (typed, address) => {
    expect(addressOf(typed)).toBe(address);
  });
});

describe("words that do something at once", () => {
  it.each([
    ["Stopp!", "stop"],
    ["osirus stop", "stop"],
    ["Ich übernehme.", "take"],
    ["Weiter mit Osirus", "give"],
    ["Ja, bitte", "yes"],
    ["Freigeben", "yes"],
  ])("%j is an order", (words, order) => {
    expect(spokenOrder(words)).toBe(order);
  });

  it.each([
    "Geh auf der Seite weiter nach unten",
    "Stopp die Zeit auf der Seite",
    "Ja, aber nur die blaue",
    "",
  ])("%j is a sentence for Osirus", (words) => {
    expect(spokenOrder(words)).toBeNull();
  });
});

describe("the line to the server", () => {
  const heard: LiveEvent[] = [];
  const links: string[] = [];
  let rests: number[] = [];
  const line = (events: LiveEvent[]) =>
    new Response(
      events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    );
  const following = (signal = new AbortController().signal) =>
    follow("s1", {
      event: (event) => void heard.push(event),
      link: (link) => void links.push(link),
      signal,
      rest: async (ms) => void rests.push(ms),
    });
  beforeEach(() => {
    heard.length = 0;
    links.length = 0;
    rests = [];
  });
  afterEach(() => vi.unstubAllGlobals());

  it("puts events together that arrive in pieces", () => {
    const whole = `data: {"type":"thinking"}\n\n: keepalive\n\ndata: {"type":"end","again":true}\n\n`;

    const first = readEvents(whole.slice(0, 30));
    const rest = readEvents(first.rest + whole.slice(30));

    expect([...first.events, ...rest.events]).toEqual([
      { type: "thinking" },
      { type: "end", again: true },
    ]);
  });

  it("goes on at once when a slice is over, until the session has ended", async () => {
    const answers = [
      line([
        { type: "session", session: session() },
        { type: "end", again: true },
      ]),
      line([
        { type: "session", session: session({ state: "ended" }) },
        { type: "end", again: false },
      ]),
    ];
    const asked = vi.fn(async () => answers.shift()!);
    vi.stubGlobal("fetch", asked);

    await following();

    expect(asked).toHaveBeenCalledTimes(2);
    expect(rests).toEqual([]);
    expect(links.at(-1)).toBe("closed");
  });

  it("tries again, with longer and longer breaks, when the line breaks", async () => {
    const answers: (() => Response)[] = [
      () => {
        throw new TypeError("no network");
      },
      () => new Response("busy", { status: 503 }),
      () => line([{ type: "session", session: session() }]),
      () => line([{ type: "end", again: false }]),
    ];
    vi.stubGlobal("fetch", async () => answers.shift()!());

    await following();

    // After the first event it counts from the beginning again.
    expect(rests).toEqual([400, 800, 400]);
    expect(links).toContain("lost");
    expect(retryMs(40)).toBe(8000);
  });

  it("says when another window has taken the session", async () => {
    vi.stubGlobal("fetch", async () =>
      line([
        { type: "session", session: session() },
        { type: "end", again: false },
      ]),
    );

    await following();

    expect(links.at(-1)).toBe("elsewhere");
  });

  it.each([401, 404])("gives up on %i and says so", async (status) => {
    const asked = vi.fn(async () => new Response("{}", { status }));
    vi.stubGlobal("fetch", asked);

    await following();

    expect(asked).toHaveBeenCalledTimes(1);
    expect(links).toEqual(["gone"]);
  });

  it.each([
    [
      "the server's own sentence",
      async () =>
        Response.json({ message: "Die Demo ist weg." }, { status: 429 }),
      "Die Demo ist weg.",
    ],
    [
      "a plain one without it",
      async () => Response.json({ error: "rate_limited" }, { status: 429 }),
      /Warte kurz/,
    ],
    [
      "one about the network when nothing answers",
      async () => {
        throw new TypeError("offline");
      },
      /Keine Verbindung/,
    ],
  ])("a refused request comes with %s", async (_name, answer, sentence) => {
    vi.stubGlobal("fetch", answer);

    const refused = await post("", { goal: "a" });

    expect(refused.ok ? "" : refused.message).toMatch(sentence);
  });
});
