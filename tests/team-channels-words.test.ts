import { describe, expect, it } from "vitest";
import {
  excerpt,
  plainLine,
  shortened,
  taskDetail,
  taskTitle,
} from "../src/lib/teams/channel-text";
import {
  addressees,
  complete,
  findMentions,
  mentionAt,
  suggestions,
} from "../src/lib/teams/mentions";

// Who a message addresses, and how a message reads in one line. The server
// and the page use the same rules, so what is marked is what was told.

const LEA = { userId: "lea", name: "Lea Brandt" };
const MIA = { userId: "mia", name: "Mia" };
const TEAM = [LEA, MIA, { userId: "ibo", name: "İbrahim Şahin" }];

const named = (text: string, people = TEAM) => addressees(text, people).named;

describe("mentioning somebody", () => {
  it("works with the whole name, and with a first name only one has", () => {
    expect(named("@Lea Brandt schaust du?")).toEqual(["lea"]);
    expect(named("Hallo @lea, schaust du?")).toEqual(["lea"]);
    expect(named("(@MIA) und @İbrahim")).toEqual(["mia", "ibo"]);
    expect(named("@ibrahim: danke")).toEqual(["ibo"]);
  });

  it("means nobody by a first name that two people have", () => {
    const people = [...TEAM, { userId: "lea2", name: "Lea Vogt" }];

    expect(named("@Lea schaust du?", people)).toEqual([]);
    expect(named("@Lea Vogt schaust du?", people)).toEqual(["lea2"]);
  });

  it("reaches both when two people have the same name", () => {
    const people = [...TEAM, { userId: "mia2", name: "Mia" }];

    expect(named("@Mia", people)).toEqual(["mia", "mia2"]);
  });

  it("takes the longer name where one begins like another", () => {
    const people = [MIA, { userId: "miam", name: "Mia Maier" }];

    expect(named("@Mia Maier", people)).toEqual(["miam"]);
    expect(named("@Mia Meier", people)).toEqual(["mia"]);
  });

  it("is not a word that only begins or ends like one", () => {
    for (const text of [
      "@Miau",
      "@Mia_2",
      "@Mia-Sophie",
      "info@mia",
      "a.b@mia.de",
      "https://chat.example/@mia",
      "Mia",
      "@ Mia",
    ])
      expect(named(text), text).toEqual([]);
  });

  it("is nothing inside code", () => {
    expect(named("`@Mia` und ``x @Mia``")).toEqual([]);
    expect(named("```\n@Mia\n```\nfertig")).toEqual([]);
    expect(named("```\n@Mia\n```\n@Lea fertig")).toEqual(["lea"]);
    // A single stray backtick hides nobody.
    expect(named("5` lang, @Mia")).toEqual(["mia"]);
  });

  it("knows everyone and the AI in every team", () => {
    expect(addressees("@alle bitte lesen", TEAM)).toEqual({
      named: [],
      everyone: true,
      ai: false,
    });
    expect(addressees("@osirus was ist offen, @Mia?", TEAM)).toEqual({
      named: ["mia"],
      everyone: false,
      ai: true,
    });
    expect(addressees("@Allerdings nicht", TEAM).everyone).toBe(false);
    // Somebody may be called like the AI; the AI is still meant.
    const osirus = [{ userId: "x", name: "Osirus" }];
    expect(addressees("@Osirus", osirus)).toMatchObject({
      named: [],
      ai: true,
    });
  });

  it("tells where it stands, so that the page can mark it", () => {
    const text = "Hallo @Lea Brandt, frag @Osirus.";

    expect(
      findMentions(text, TEAM).map(({ start, end }) => text.slice(start, end)),
    ).toEqual(["@Lea Brandt", "@Osirus"]);
  });

  it("stays quick on a text made to be slow", () => {
    const started = performance.now();
    for (const piece of [
      "`",
      "`a",
      "@",
      "@Mia`",
      "```\n",
      "[",
      "[a](",
      "\n",
      "*",
    ]) {
      const text = piece.repeat(Math.ceil(8_000 / piece.length));
      addressees(text, TEAM);
      plainLine(text);
    }
    expect(performance.now() - started).toBeLessThan(1_500);
  });
});

describe("suggesting names while typing", () => {
  const may = { askAi: true, callEveryone: true };
  const names = (query: string, allowed = may) =>
    suggestions(query, TEAM, allowed).map((one) => one.name);

  it("begins at an @ and follows what is typed after it", () => {
    expect(mentionAt("Hallo @Le", 9)).toEqual({ start: 6, query: "Le" });
    expect(mentionAt("Hallo @Lea Br", 13)).toEqual({
      start: 6,
      query: "Lea Br",
    });
    expect(mentionAt("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionAt("a@b", 3)).toBeNull();
    expect(mentionAt("@Lea\nund", 8)).toBeNull();
    // Only what stands before the cursor counts.
    expect(mentionAt("Hallo @Lea", 5)).toBeNull();
  });

  it("offers the AI, everyone and the people, beginning with the best match", () => {
    expect(names("")).toEqual([
      "Osirus",
      "alle",
      "Lea Brandt",
      "Mia",
      "İbrahim Şahin",
    ]);
    expect(names("br")).toEqual(["Lea Brandt"]);
    expect(names("i")).toEqual(["İbrahim Şahin"]);
    expect(names("", { askAi: false, callEveryone: false })).toEqual([
      "Lea Brandt",
      "Mia",
      "İbrahim Şahin",
    ]);
  });

  it("ends once the name is written or nobody fits", () => {
    expect(names("Mia ")).toEqual([]);
    expect(names("Lea ")).toEqual(["Lea Brandt"]);
    expect(names("Lea Brandt wie")).toEqual([]);
    expect(names("xyz")).toEqual([]);
  });

  it("puts the name in with one space after it", () => {
    expect(complete("Hallo @Le", 9, 6, "Lea Brandt")).toEqual({
      text: "Hallo @Lea Brandt ",
      cursor: 18,
    });
    expect(complete("@Le kommst du?", 3, 0, "Lea Brandt")).toEqual({
      text: "@Lea Brandt kommst du?",
      cursor: 12,
    });
    expect(complete("(@Le)", 4, 1, "Lea Brandt")).toEqual({
      text: "(@Lea Brandt)",
      cursor: 12,
    });
  });
});

describe("a message in one line", () => {
  it("says the words without the signs that shape them", () => {
    expect(
      plainLine(
        "## Plan\n\n- **Eiche** bestellen\n- [Liste](https://a.example/x)\n\n> `42` Stück",
      ),
    ).toBe("Plan Eiche bestellen Liste 42 Stück");
    expect(plainLine("```ts\nconst a = 1;\n```")).toBe("const a = 1;");
    expect(plainLine("2 * 3 = 6 und a_b_c")).toBe("2 * 3 = 6 und a_b_c");
  });

  it("becomes the title of a task by its first line", () => {
    expect(taskTitle("\n\n**Angebot** nachfassen\nbis Freitag", 160)).toBe(
      "Angebot nachfassen",
    );
    expect(taskTitle("```\n```", 160)).toBe("");
    const long = taskTitle("Wort ".repeat(60), 160);
    expect(long.length).toBeLessThanOrEqual(160);
    expect(long.endsWith("Wort…")).toBe(true);
  });

  it("goes into the description in full when the title does not say it all", () => {
    const chars = { title: 160, detail: 100 };

    expect(taskDetail("**Angebot** nachfassen", chars)).toBe("");
    expect(
      taskDetail("## Angebot nachfassen\n\n- **Eiche**\n- Esche\n", chars),
    ).toBe("Angebot nachfassen\n\n- Eiche\n- Esche");
    expect(taskDetail("Wort ".repeat(60), chars).length).toBeLessThan(101);
  });

  it("is never cut inside an emoji", () => {
    expect(shortened("👍".repeat(10), 10)).toBe("👍👍👍👍…");
  });
});

describe("a search result", () => {
  const text = (marked: string) =>
    excerpt(marked)
      .map((part) => (part.found ? `<${part.text}>` : part.text))
      .join("");

  it("shows the found words with what stands around them", () => {
    expect(text("Die \uE000Eiche\uE001 ist **\uE000bestellt\uE001**.")).toBe(
      "Die <Eiche> ist <bestellt>.",
    );
  });

  it("begins shortly before the first of them in a long message", () => {
    const line = text(
      `${"Wort ".repeat(60)}\uE000Eiche\uE001 ${"danach ".repeat(60)}`,
    );

    expect(line).toMatch(/^… Wort .*<Eiche> danach .* …$/);
    expect(line.length).toBeLessThan(220);
  });

  it("shows the word even where there is no space to begin at", () => {
    expect(text(`${"x".repeat(200)}\uE000Eiche\uE001`)).toContain("<Eiche>");
  });
});
