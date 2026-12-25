import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  historyText,
  type HistoryEntry,
} from "../src/lib/teams/customer-types";

// What the customer screens say, rendered from the made-up customers of the
// browser previews.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push() {}, replace() {}, refresh() {} }),
}));
vi.mock("../src/components/shell/page-frame", () => ({
  PageFrame: (props: { title: string; children: ReactNode }) =>
    createElement(
      "main",
      null,
      createElement("h1", null, props.title),
      props.children,
    ),
}));

const { CustomerFixture } =
  await import("../src/app/ui-fixtures/customer-fixtures");
const { customersHref, customerView, dealsHref } =
  await import("../src/components/team/customers/views");
const { wrongTexts } =
  await import("../src/components/team/customers/customer-texts");

const html = (surface: Parameters<typeof CustomerFixture>[0]["surface"]) =>
  renderToStaticMarkup(createElement(CustomerFixture, { surface }));
const text = (surface: Parameters<typeof CustomerFixture>[0]["surface"]) =>
  html(surface)
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

describe("which customers an address names", () => {
  it("reads it as it was written, and anything else as everyone's", () => {
    for (const mine of [false, true])
      for (const state of [null, "lead", "customer", "former"] as const) {
        const view = { mine, state };
        const { searchParams } = new URL(
          customersHref(view),
          "https://osirus.test",
        );
        expect(customerView(Object.fromEntries(searchParams))).toEqual(view);
      }
    expect(customerView({ wer: "alle", stand: ["kunde", "x"] })).toEqual({
      mine: false,
      state: null,
    });
    expect(dealsHref(true)).toBe("/app/team/customers/deals?wer=meine");
  });
});

describe("the list", () => {
  it("names state, place, contact, open deals and who looks after them", () => {
    const list = text("customers");

    expect(list).toMatch(
      /Architekturbüro Hansen & Partner Kunde Lübeck Birte Hansen 2 offene Vorgänge, 18\.450,50\s€ LN Lea Nordmann/,
    );
    expect(list).toMatch(/Familie Petersen Kunde Privatkunde Ahrensburg/);
    expect(list).toMatch(/Hotel Seeblick Ehemalig .* Noch niemand/);
    expect(list).toContain("Alle 1.255");
    expect(list).toContain("Interessenten (12)");
    expect(list).toContain("Weitere laden");
  });
});

describe("a customer's page", () => {
  it("says who did what, with reasons and what the AI wrote", () => {
    const page = text("customer");

    expect(page).toContain("hat einen Anruf mit Birte Hansen festgehalten");
    expect(page).toContain(
      "Adam Wegener hat den Vorgang „Empfang für die Praxis Lindenweg“ auf „Angebot“ gesetzt",
    );
    expect(page).toContain("Grund: Sie haben günstiger gebraucht gekauft");
    expect(page).toContain("hat eine Notiz der KI abgelegt");
    // Whoever left has no name; a contact who was deleted neither.
    expect(page).toContain("Ehemaliges Mitglied hat ein Treffen");
    expect(page).toContain("Adam Wegener hat einen Kontakt gelöscht");
    expect(page).toContain("Abschluss war am 18. Dezember erwartet");
    expect(page).toContain("Abgeschlossen (2)");
  });

  it("offers nothing to change to somebody who cannot work", () => {
    const page = html("customer-idle");

    expect(page).toContain("Architekturbüro Hansen &amp; Partner");
    for (const action of [
      "Bearbeiten",
      "Neuer Vorgang",
      "Neue Aufgabe",
      "Kontakt hinzufügen",
      "Eintragen",
      "löschen",
      "Löschen",
    ])
      expect(page).not.toContain(action);
    expect(page.match(/<select[^>]*disabled/g)).toHaveLength(2);
  });

  it("asks a private customer for no website and no contacts", () => {
    const page = text("customer-private");

    expect(page).toContain("Murat Yılmaz Privatkunde");
    expect(page).toContain("Noch keine Kontaktdaten.");
    expect(page).not.toContain("Kontakte");
  });
});

describe("the deals", () => {
  it("lead to the customer, and say when they were expected", () => {
    const board = html("deals");

    expect(board).toMatch(
      /href="\/app\/team\/customers\/[0-9a-f-]+#vorgang-[0-9a-f-]+"/,
    );
    expect(text("deals")).toMatch(/Verloren am 20\. November: Sie haben/);
    expect(text("deals-empty")).toContain("Ersten Vorgang anlegen");
  });
});

describe("what is typed about a customer", () => {
  it("is checked before the server is asked", () => {
    const fine = { name: "Falk", email: "", website: "" };
    expect(wrongTexts(fine)).toEqual({});
    expect(
      Object.keys(wrongTexts({ name: " ", email: "nix", website: "kein ort" })),
    ).toEqual(["name", "website", "email"]);
    // A private customer has no such field.
    expect(wrongTexts({ name: "Falk", email: "a@b.de" })).toEqual({});
  });
});

describe("the sentences of the history", () => {
  const LEA = { id: "lea", name: "Lea" };
  const MIA = { id: "mia", name: "Mia" };
  const NOBODY = { id: null, name: null };
  const said = (entry: Partial<HistoryEntry>, kind = "company" as const) =>
    historyText(
      {
        id: "e",
        position: "1",
        kind: "note",
        actor: LEA,
        happenedOn: "2026-12-01",
        contact: NOBODY,
        deal: { id: null, title: null },
        from: NOBODY,
        to: NOBODY,
        fromValue: null,
        toValue: null,
        fields: [],
        body: null,
        fromAi: false,
        createdAt: "2026-12-01T09:00:00.000Z",
        ...entry,
      },
      kind,
    );

  it("name people, deals and what changed", () => {
    const deal = { id: "d", title: "Dach" };
    expect(said({ kind: "owner", to: MIA })).toBe(
      "hat Mia die Zuständigkeit gegeben",
    );
    expect(said({ kind: "owner", to: LEA })).toBe("ist jetzt zuständig");
    expect(said({ kind: "owner", from: MIA })).toBe(
      "hat die Zuständigkeit entfernt (vorher Mia)",
    );
    expect(said({ kind: "deal_owner", to: LEA, deal })).toBe(
      "hat den Vorgang „Dach“ übernommen",
    );
    expect(said({ kind: "edited", fields: ["phone", "city"] })).toBe(
      "hat die Telefonnummer und den Ort geändert",
    );
    expect(
      said({ kind: "deal_edited", deal, fields: ["amount", "expected"] }),
    ).toBe("hat beim Vorgang „Dach“ den Betrag und den Abschluss geändert");
    expect(said({ kind: "state", toValue: "former" })).toBe(
      "hat den Stand auf „Ehemalig“ gesetzt",
    );
    expect(said({ kind: "created", to: MIA })).toBe(
      "hat die Firma angelegt, zuständig ist Mia",
    );
  });
});
