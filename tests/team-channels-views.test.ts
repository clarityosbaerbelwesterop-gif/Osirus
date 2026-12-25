import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ADAM,
  channelFixture,
  LEA,
  message,
  TARIK,
  type ChannelFixtureData,
} from "../src/app/ui-fixtures/channel-data";
import type { MessageView } from "../src/lib/teams/channel-types";
import type { TeamView } from "../src/lib/teams/types";

// What a channel shows, as the server sends it: before any script has run.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push() {}, replace() {}, refresh() {} }),
  useParams: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../src/components/shell/page-frame", () => ({
  PageFrame: (props: { title: string; children: ReactNode }) =>
    createElement("main", null, props.children),
}));

const { ChannelFixture } =
  await import("../src/app/ui-fixtures/channel-fixtures");
const { offersFor } = await import("../src/components/team/channels/offers");

const html = (data: ChannelFixtureData) =>
  renderToStaticMarkup(createElement(ChannelFixture, { data }));
const words = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

/** The general channel with only these messages, all of them read. */
function talk(...messages: MessageView[]): ChannelFixtureData {
  const data = channelFixture("team-channels");
  return { ...data, room: { ...data.room, messages, readTo: 1_000 } };
}
const as = (data: ChannelFixtureData, me: Partial<TeamView["me"]>) => ({
  ...data,
  team: { ...data.team, me: { ...data.team.me, ...me } },
  start: {
    ...data.start,
    people: {
      ...data.start.people,
      members: data.start.people.members.map((one) =>
        one.userId === (me.userId ?? LEA) ? { ...one, ...me } : one,
      ),
    },
  },
});

describe("what somebody wrote is only ever text", () => {
  const written = (body: string) => html(talk(message(1, ADAM, 5, body)));

  it("shows tags as they were typed and runs none of them", () => {
    const page = written(
      'Hallo <script>alert(1)</script> <b onclick="x()">du</b> <iframe src="https://evil.example"></iframe>',
    );

    expect(page).not.toMatch(/<script|<iframe|<b onclick/);
    expect(page).toContain("&lt;script&gt;");
  });

  it("offers a picture as a link and fetches nothing", () => {
    const page = written("![Plan](https://evil.example/pixel.png)");

    expect(page).not.toContain("<img");
    expect(page).toMatch(
      /<a href="https:\/\/evil\.example\/pixel\.png"[^>]*rel="noopener noreferrer nofollow"[^>]*>Bild: Plan<\/a>/,
    );
  });

  it("makes no link that could run something", () => {
    const page = written("[klick](javascript:alert(1)) [d](data:text/html,x)");

    expect(page).not.toMatch(/href="(javascript|data):/);
  });

  it("keeps the lines somebody made, and lists and code", () => {
    const page = written("Erstens\nzweitens\n\n- Tür\n- Fenster\n\n`Eiche`");

    expect(page).toMatch(/Erstens<br\/>\s*zweitens/);
    expect(page).toMatch(/<li>Tür<\/li>\s*<li>Fenster<\/li>/);
    expect(page).toContain("<code>Eiche</code>");
  });
});

describe("names in a message", () => {
  it("marks whom it is for, and the reader more than others", () => {
    const page = html(
      talk(message(1, ADAM, 5, "@Lea Nordmann und @Tarik Aydin, @Osirus auch")),
    );

    expect(page).toContain(
      '<span class="channel-mention channel-mention-me">@Lea Nordmann</span>',
    );
    expect(page).toContain('<span class="channel-mention">@Tarik Aydin</span>');
    expect(page).toContain('<span class="channel-mention">@Osirus</span>');
  });

  it("marks none in code, in a link or in what the AI wrote", () => {
    const page = html(
      talk(
        message(
          1,
          ADAM,
          5,
          "`@Lea Nordmann` [@Lea Nordmann](https://a.example)",
        ),
        message(2, LEA, 4, "@Lea Nordmann hat gefragt.", { answer: "done" }),
      ),
    );

    expect(page).not.toContain("channel-mention");
  });

  it("speaks of a former member and never of an empty name", () => {
    const page = words(html(talk(message(1, null, 5, "Alter Eintrag"))));

    expect(page).toContain("Ehemaliges Mitglied");
  });
});

describe("a message says what became of it", () => {
  it("leaves only its place when it was deleted", () => {
    const page = html(talk(message(1, ADAM, 5, "", { deleted: true })));

    expect(words(page)).toContain("Nachricht gelöscht");
    expect(page).not.toContain("Mehr zur Nachricht");
  });

  it("says that it was changed, and that the AI wrote it", () => {
    const page = words(
      html(
        talk(
          message(1, ADAM, 5, "Neuer Preis", { edited: true }),
          message(2, LEA, 4, "Drei Aufgaben.", { answer: "done" }),
        ),
      ),
    );

    expect(page).toContain("bearbeitet");
    expect(page).toMatch(/Osirus KI/);
    expect(page).toContain("Von der KI geschrieben. Prüfe Wichtiges nach.");
  });

  it("shows the task made from it and how it stands, but not once it is deleted", () => {
    const task = {
      id: "t1",
      title: "Lager aufräumen",
      state: "blocked",
      assigneeId: TARIK,
    } as const;
    const with_ = (patch: Partial<MessageView>) =>
      html(talk(message(1, ADAM, 5, "Lager aufräumen", { task, ...patch })));

    expect(with_({})).toContain('href="/app/team/tasks/t1"');
    expect(words(with_({}))).toMatch(
      /Aufgabe: Lager aufräumen Blockiert ?, Tarik Aydin/,
    );
    expect(with_({ body: "", deleted: true })).not.toContain("aufräumen");
  });

  it("lets only whoever asked stop the AI or ask again", () => {
    const working = message(1, LEA, 1, "", { answer: "working" });
    const failed = message(1, TARIK, 1, "", { answer: "failed" });

    expect(words(html(talk(working)))).toContain("Stoppen");
    expect(words(html(talk({ ...working, authorId: TARIK })))).not.toContain(
      "Stoppen",
    );
    expect(words(html(talk(failed)))).not.toContain("Noch einmal fragen");
    expect(words(html(talk({ ...failed, authorId: LEA })))).toContain(
      "Noch einmal fragen",
    );
  });

  it("explains a used-up budget to whoever asked", () => {
    const page = words(
      html(talk(message(1, LEA, 1, "", { answer: "refused" }))),
    );

    expect(page).toContain("Dein Kontingent ist aufgebraucht");
  });
});

describe("what one can do with a message", () => {
  const member = { userId: LEA, role: "member", seated: true } as const;
  const admin = { ...member, role: "admin" } as const;
  const may = { write: true, work: true };
  const theirs = message(1, ADAM, 5, "Hallo");
  const mine = message(2, LEA, 5, "Hallo");

  it("depends on whose it is and on the role", () => {
    expect(offersFor(theirs, false, member, may)).toEqual(["thread", "task"]);
    expect(offersFor(mine, false, member, may)).toEqual([
      "thread",
      "task",
      "edit",
      "remove",
    ]);
    expect(offersFor(theirs, true, admin, may)).toEqual(["task", "remove"]);
  });

  it("is less in a closed channel and without a seat", () => {
    const closed = { write: false, work: true };
    const nothing = { write: false, work: false };

    expect(offersFor(mine, false, member, closed)).toEqual([
      "thread",
      "task",
      "remove",
    ]);
    // Nothing at all: then there is no menu either.
    expect(offersFor(theirs, true, member, nothing)).toEqual([]);
  });

  it("makes one task of it, and none of an answer that never came", () => {
    const task = { id: "t", title: "Da", state: "open", assigneeId: null };
    const has = { ...theirs, task: task as MessageView["task"] };
    const failed = message(3, ADAM, 5, "", { answer: "failed" });
    const done = message(4, ADAM, 5, "Drei.", { answer: "done" });

    expect(offersFor(has, true, member, may)).toEqual([]);
    expect(offersFor(failed, true, member, may)).toEqual([]);
    expect(offersFor(done, true, member, may)).toEqual(["task"]);
    // Asked by oneself, but not one's own words to change.
    expect(offersFor({ ...done, authorId: LEA }, true, member, may)).toEqual([
      "task",
      "remove",
    ]);
  });
});

describe("around the messages", () => {
  it("draws the line where the new ones begin and says who is away", () => {
    const page = html(channelFixture("team-channels"));

    expect(page.indexOf("Mittwoch ganztägig")).toBeLessThan(
      page.indexOf("channel-news"),
    );
    expect(page.indexOf("channel-news")).toBeLessThan(
      page.indexOf("der Lack für die Küchenfront"),
    );
    expect(words(page)).toContain("Abwesend bis 6. Januar 2099");
  });

  it("offers a summary after an absence, and only with a seat", () => {
    const back = channelFixture("team-channels");
    const offer = "Was war los?";

    expect(words(html(back))).toContain(offer);
    expect(words(html(as(back, { seated: false })))).not.toContain(offer);
    expect(words(html(talk(message(1, ADAM, 5, "Gelesen"))))).not.toContain(
      offer,
    );
  });

  it("explains an empty channel and offers one thing to do", () => {
    const page = html(channelFixture("team-channels-empty"));
    const place = /<li class="channel-empty">.*?<\/li>/s.exec(page)?.[0] ?? "";

    expect(words(place)).toContain("In „Allgemein“ steht noch nichts");
    expect(words(place)).toContain("alle im Team lesen mit");
    expect(place.match(/<button/g)).toHaveLength(1);
  });

  it("has no field where nobody writes any more, and says why", () => {
    const page = html(channelFixture("team-channels-archived"));

    expect(page).not.toContain("<textarea");
    expect(words(page)).toContain("Dieser Kanal ist archiviert.");
    expect(words(page)).toContain("Wieder öffnen");
  });

  it("lets somebody without a seat read, and nothing else", () => {
    const page = html(
      as(channelFixture("team-channels"), { role: "member", seated: false }),
    );

    expect(page).not.toContain("<textarea");
    expect(words(page)).toContain("Zum Schreiben brauchst du einen Platz");
    expect(words(page)).not.toContain("Neuer Kanal");
    expect(words(page)).not.toContain("Kanal ändern");
  });

  it("offers to change a channel to whoever made it and to admins only", () => {
    const own = channelFixture("team-channels-long");
    const label = 'aria-label="Kanal ändern"';

    expect(html(own)).toContain(label);
    expect(html(as(own, { role: "member" }))).not.toContain(label);
    expect(html(channelFixture("team-channels"))).not.toContain(label);
  });

  it("points to other channels with something new, not to the open one", () => {
    const page = words(html(channelFixture("team-channels")));

    expect(page).toMatch(/Einkauf 3 ungelesen/);
    expect(page).toMatch(/Allgemein @1 Du wurdest erwähnt/);
    expect(page).not.toMatch(/Allgemein[^A-Z]*ungelesen/);
  });
});
