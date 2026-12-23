import { describe, expect, it } from "vitest";
import {
  MEMORY_LIMITS,
  factsFrom,
  learnMessages,
  mayHoldFacts,
  memoriesPrompt,
  ownWords,
  refusedFact,
  sameFact,
  type Memory,
} from "../src/lib/agents/memories";

// The rules for what a bot remembers: what is never kept, what counts as the
// same fact, and how much of it reaches the prompt.

const reply = (...facts: unknown[]) => JSON.stringify({ facts });
const kept = (fact: string, message = "Ich erzähle dir etwas über mich.") =>
  factsFrom(reply(fact), message, []);

const memory = (id: number, fact: string, over: Partial<Memory> = {}) => ({
  id: `m${id}`,
  fact,
  createdAt: new Date(Date.UTC(2026, 0, id)).toISOString(),
  lastUsedAt: null,
  ...over,
});

describe("what is never kept", () => {
  it.each([
    "Das Passwort für das WLAN ist Sommer2026.",
    "Die PIN lautet 4711.",
    "Nutzt den API-Key für den Shop.",
    "Der Token heißt abc.",
    "Die IBAN ist DE89 3704 0044 0532 0130 00.",
    "Zahlt mit 4111 1111 1111 1111.",
    "Der Schlüssel ist sk-proj-9f8e7d6c5b4a39281706.",
    "Hat eine neue Kreditkarte.",
  ])("access and payment data: %s", (fact) => {
    expect(kept(fact)).toEqual([]);
  });

  it.each([
    "Hat Diabetes Typ 2.",
    "Leidet unter Schlafstörungen.",
    "Die Tochter hat eine Nussallergie.",
    "Geht mittwochs zur Therapie.",
    "Hat morgen einen Termin beim Hausarzt.",
    "Ist schwanger.",
    "Ist katholisch.",
    "Geht sonntags in die Kirche.",
    "Lebt halal.",
    "Wählt die Grünen.",
    "Ist Mitglied der SPD.",
    "Ist in der Gewerkschaft.",
    "Der Kollege ist schwul.",
    "Hat einen Migrationshintergrund.",
  ])("special categories under Art. 9 GDPR: %s", (fact) => {
    expect(kept(fact)).toEqual([]);
  });

  it.each([
    "Mag kurze Antworten.",
    "Trinkt am liebsten Schwarztee.",
    "Plant im Sommer eine Harztour.",
    "Arbeitet mit Frank am Projekt Nordlicht.",
    "Möchte Verzögerungen verhindern.",
    "Findet Details am allerwichtigsten.",
    "Schreibt Beträge immer in Euro.",
    "Trägt Verantwortung für 12 Leute.",
  ])("but everyday facts are: %s", (fact) => {
    expect(refusedFact(fact)).toBe(false);
    expect(kept(fact)).toEqual([fact]);
  });
});

describe("whose words are read", () => {
  it("leaves out quoted lines, code and a pasted mail", () => {
    const message = [
      "Ich arbeite mit Jana. Antworte ihr bitte:",
      "```",
      "const geheim = 1;",
      "```",
      "> Ich mag keine Meetings",
      "Von: Jana Beispiel",
      "Betreff: Urlaub",
      "Ich bin ab Montag weg.",
    ].join("\n");
    expect(ownWords(message)).toBe("Ich arbeite mit Jana. Antworte ihr bitte:");
  });

  it("keeps only the introduction of a letter that carries a sign-off", () => {
    const message =
      "Fass das zusammen: Sehr geehrte Damen, ich habe gekündigt.\n\nMit freundlichen Grüßen\nPeter";
    expect(ownWords(message)).toBe("Fass das zusammen");
  });

  it("sends the model only the person's own words", () => {
    const sent = learnMessages({
      botName: "Ada",
      message: "Ich mag es kurz.\nVon: Peter\nMein Gehalt ist geheim.",
      known: ["Wohnt in Kiel."],
    });
    const text = sent.map((entry) => entry.content).join("\n");
    expect(text).toContain("Ich mag es kurz.");
    expect(text).toContain("- Wohnt in Kiel.");
    expect(text).not.toContain("Gehalt");
  });

  it("drops a fact that repeats a long pasted text word for word", () => {
    const pasted =
      "Kunde Meier hat gestern alle Lieferungen für das ganze Jahr abbestellt. " +
      "Weiterer Text ".repeat(60);
    const fact =
      "Kunde Meier hat gestern alle Lieferungen für das ganze Jahr abbestellt.";
    expect(kept(fact, pasted)).toEqual([]);
    // One's own short sentence may stay as it was written.
    expect(kept(fact, fact)).toEqual([fact]);
  });
});

describe("when a message is read at all", () => {
  it.each([
    ["Merk dir, dass ich Berichte als Tabelle mag.", true],
    ["Mein Team heißt Nordlicht.", true],
    ["Antworte künftig kürzer.", true],
    ["Danke dir!", false],
    ["Was ist die Hauptstadt von Peru?", false],
    ["Mein Passwort ist Sommer2026, merk es dir.", false],
  ])("%s", (message, expected) => {
    expect(mayHoldFacts(message)).toBe(expected);
  });
});

describe("what a reply of the model becomes", () => {
  it("keeps at most three facts, on one line each", () => {
    const facts = factsFrom(
      reply(
        "Mag\n  Tee.",
        "Wohnt in Kiel.",
        "Arbeitet bei Nordlicht.",
        "Hat zwei Söhne.",
      ),
      "…",
      [],
    );
    expect(facts).toHaveLength(MEMORY_LIMITS.perTurn);
    expect(facts[0]).toBe("Mag Tee.");
  });

  it("leaves out what is known, repeated, too long or no text", () => {
    expect(
      factsFrom(
        reply(
          "mag kurze antworten",
          "Wohnt in Kiel.",
          "Wohnt in Kiel",
          "x".repeat(301),
          7,
        ),
        "…",
        ["Mag kurze Antworten."],
      ),
    ).toEqual(["Wohnt in Kiel."]);
  });

  it.each(["", "Nichts gefunden.", '{"facts": "Mag Tee"}', "{kaputt"])(
    "is nothing for an unusable reply: %s",
    (text) => {
      expect(factsFrom(text, "…", [])).toEqual([]);
    },
  );

  it("tells a changed number or a negation from a repetition", () => {
    expect(sameFact("Hat am 3. März Urlaub", "Hat am 5. März Urlaub")).toBe(
      false,
    );
    expect(
      sameFact(
        "Mag in Berichten am Ende bunte Tabellen",
        "Mag in Berichten am Ende nicht bunte Tabellen",
      ),
    ).toBe(false);
    expect(sameFact("Mag kurze Antworten.", "mag  kurze Antworten")).toBe(true);
  });
});

describe("the block in the system prompt", () => {
  it("is empty without memories", () => {
    expect(memoriesPrompt([], "Hallo")).toEqual({ text: "", used: [] });
  });

  it("stays within its limit with a full memory of long facts", () => {
    const full = Array.from({ length: MEMORY_LIMITS.perBot }, (_, index) =>
      memory((index % 28) + 1, `${index} ${"Fakt ".repeat(50)}`.trim(), {
        id: `m${index}`,
      }),
    );
    const { text, used } = memoriesPrompt(full, "Hallo");
    expect(text.length).toBeLessThanOrEqual(MEMORY_LIMITS.prompt);
    expect(used.length).toBeGreaterThan(0);
  });

  it("prefers facts that share a word with the message, then the recent ones", () => {
    const filler = Array.from({ length: 27 }, (_, index) =>
      memory(index + 2, `${"Füllung ".repeat(12)}${index}`),
    );
    // As long as the others, so it does not just fill the last free space.
    const old = memory(
      1,
      `Das Projekt Nordlicht endet im Mai${", nicht früher".repeat(5)}.`,
    );
    const about = memoriesPrompt([old, ...filler], "Wie steht Nordlicht?");
    const other = memoriesPrompt([old, ...filler], "Wie wird das Wetter?");
    expect(about.text).toContain("Nordlicht");
    expect(other.text).not.toContain("Nordlicht");
    expect(other.used).toContain("m28");
  });

  it("is the same text for the same facts, whatever the message", () => {
    const facts = [memory(1, "Mag Tee."), memory(2, "Wohnt in Kiel.")];
    expect(memoriesPrompt(facts, "Wo gibt es Tee?").text).toBe(
      memoriesPrompt(facts, "Was ist in Kiel los?").text,
    );
  });
});
