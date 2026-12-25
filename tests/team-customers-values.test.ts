import { describe, expect, it } from "vitest";
import {
  changeDealSchema,
  createCustomerSchema,
  createDealSchema,
  entrySchema,
  similarCustomersSchema,
} from "../src/lib/teams/customer-input";
import {
  historyText,
  type HistoryEntry,
} from "../src/lib/teams/customer-types";
import {
  amountText,
  centsOf,
  euroLabel,
  mailAddress,
  mailLink,
  phoneLink,
  webAddress,
  webLabel,
} from "../src/lib/teams/customer-values";

// What people type about a customer, read without guessing, and what the
// history says in words.

// Intl writes a no-break space before the euro sign.
const plain = (text: string) => text.replace(/\u00a0/g, " ");

describe("a website", () => {
  it.each([
    ["muster.de", "https://muster.de"],
    [" https://www.Muster.de/ ", "https://www.muster.de"],
    ["http://muster.de/kontakt?x=1", "http://muster.de/kontakt?x=1"],
    ["müller.de", "https://müller.de"],
    ["Müller.de/Über-uns", "https://müller.de/%C3%9Cber-uns"],
    ["muster.de:8443/a", "https://muster.de:8443/a"],
  ])("%s is %s", (typed, address) => {
    expect(webAddress(typed)).toBe(address);
  });

  it.each([
    "",
    "muster",
    "muster .de",
    "javascript:alert(1)",
    "javascript://muster.de/%0aalert(1)",
    "data:text/html,x",
    "ftp://muster.de",
    "info@muster.de",
    "https://user:pass@muster.de",
    `https://muster.de/${"a".repeat(300)}`,
  ])("%s is none", (typed) => {
    expect(webAddress(typed)).toBeNull();
  });

  it("is shown short", () => {
    expect(webLabel("https://www.muster.de/")).toBe("muster.de");
    expect(webLabel("http://muster.de/kontakt")).toBe("muster.de/kontakt");
  });
});

describe("an e-mail address", () => {
  it("is kept in small letters, also with an umlaut", () => {
    expect(mailAddress(" Anna.Weber@Muster.DE ")).toBe("anna.weber@muster.de");
    expect(mailAddress("info@müller.de")).toBe("info@müller.de");
  });
  it.each([
    "anna",
    "anna@muster",
    "a b@muster.de",
    "Anna <a@b.de>",
    "a@b.de; c@d.de",
  ])("%s is none", (typed) => {
    expect(mailAddress(typed)).toBeNull();
  });
});

describe("the link that writes to somebody", () => {
  it.each([
    ["anna.weber@muster.de", "mailto:anna.weber@muster.de"],
    ["anna+rechnung@muster.de", "mailto:anna%2Brechnung@muster.de"],
    // Not one receiver more than the address has.
    ["info?bcc=x&cc=y@muster.de", "mailto:info%3Fbcc%3Dx%26cc%3Dy@muster.de"],
  ])("%s is %s", (address, link) => {
    expect(mailLink(address)).toBe(link);
  });
});

describe("a phone number", () => {
  it.each([
    ["0221 / 12 34-56", "tel:0221123456"],
    ["+49 (0)221 123456", "tel:+49221123456"],
    ["(0221) 123456", "tel:0221123456"],
    ["0049 221 123456", "tel:0049221123456"],
  ])("%s dials %s", (typed, link) => {
    expect(phoneLink(typed)).toBe(link);
  });
  // Dialling the wrong number is worse than dialling none.
  it.each([
    "0221 123456 oder 0151 998877",
    "Zentrale",
    "0221 123456 / 0151 99887766",
    "12",
  ])("%s dials nothing", (typed) => {
    expect(phoneLink(typed)).toBeNull();
  });
});

describe("an amount", () => {
  it.each([
    ["12.500", 1_250_000],
    ["12.500,50 €", 1_250_050],
    ["12500,5", 1_250_050],
    ["12500.50", 1_250_050],
    ["1,250.00", 125_000],
    ["1 250", 125_000],
    ["1.250,00 EUR ", 125_000],
    ["99 Euro", 9_900],
    ["0", 0],
    ["0,07", 7],
    ["1.000.000.000", 100_000_000_000],
  ])("%s is %i cents", (typed, cents) => {
    expect(centsOf(typed)).toBe(cents);
  });
  it.each([
    "",
    "viel",
    "-5",
    "12,500",
    "1.2500",
    "12.50.00",
    "1,2,3",
    "1.000.000.001",
    "1e9",
  ])("%s is none", (typed) => {
    expect(centsOf(typed)).toBeNull();
  });

  it("is written as in German, with cents only when there are some", () => {
    expect(plain(euroLabel(1_250_000))).toBe("12.500 €");
    expect(plain(euroLabel(1_250_050))).toBe("12.500,50 €");
    expect(plain(euroLabel(0))).toBe("0 €");
    expect(plain(euroLabel(123_456_789_012_345))).toBe(
      "1.234.567.890.123,45 €",
    );
  });

  it("comes back unchanged from the field it is edited in", () => {
    for (const cents of [0, 7, 100, 99_999, 1_250_050, 100_000_000_000])
      expect(centsOf(amountText(cents))).toBe(cents);
    expect(amountText(null)).toBe("");
  });
});

describe("what the routes accept", () => {
  it("turns empty fields into nothing and refuses what cannot be read", () => {
    const company = {
      kind: "company",
      name: "  Muster\u0000  GmbH ",
      website: " ",
      phone: "",
    };
    expect(createCustomerSchema.parse(company)).toEqual({
      kind: "company",
      name: "Muster GmbH",
      website: null,
      email: null,
      phone: null,
      city: null,
      note: "",
      state: "lead",
      ownerId: null,
    });
    for (const wrong of [
      { name: " " },
      { website: "muster" },
      { email: "anna" },
      { state: "vip" },
      { ownerId: "1" },
      { name: "x".repeat(161) },
    ])
      expect(
        createCustomerSchema.safeParse({ ...company, ...wrong }).success,
        JSON.stringify(wrong),
      ).toBe(false);
  });

  it("wants a reason for a lost deal, and for no other", () => {
    const deal = { title: "Dach" };
    expect(createDealSchema.safeParse(deal).success).toBe(true);
    expect(createDealSchema.safeParse({ ...deal, phase: "lost" }).success).toBe(
      false,
    );
    expect(
      createDealSchema.safeParse({ ...deal, lostReason: "Zu teuer" }).success,
    ).toBe(false);
    expect(
      changeDealSchema.safeParse({ phase: "lost", lostReason: " " }).success,
    ).toBe(false);
    expect(
      changeDealSchema.safeParse({ phase: "lost", lostReason: "Zu teuer" })
        .success,
    ).toBe(true);
    expect(changeDealSchema.safeParse({}).success).toBe(false);
    for (const amountCents of [-1, 1.5, 100_000_000_001, "5"])
      expect(
        createDealSchema.safeParse({ ...deal, amountCents }).success,
        String(amountCents),
      ).toBe(false);
  });

  it("knows a day from a slip, and only a note comes from the AI", () => {
    const entry = {
      kind: "call",
      body: "Ruft wieder an.",
      happenedOn: "2026-12-24",
    };
    expect(entrySchema.safeParse(entry).success).toBe(true);
    for (const wrong of [
      { happenedOn: "0202-12-24" },
      { happenedOn: "2026-02-30" },
      { body: "\n " },
      { fromAi: true },
      { kind: "created" },
    ])
      expect(
        entrySchema.safeParse({ ...entry, ...wrong }).success,
        JSON.stringify(wrong),
      ).toBe(false);
  });

  it("answers the hint for what is only half typed", () => {
    expect(
      similarCustomersSchema.parse({
        name: "Mus",
        website: "mus",
        email: "a@",
      }),
    ).toEqual({ name: "Mus", website: null, email: null });
  });
});

describe("the history in words", () => {
  const NOBODY = { id: null, name: null };
  const lea = { id: "1", name: "Lea" };
  const ben = { id: "2", name: "Ben" };
  const entry = (values: Partial<HistoryEntry>): HistoryEntry => ({
    id: "e",
    position: "1",
    kind: "note",
    actor: lea,
    happenedOn: "2026-12-24",
    contact: NOBODY,
    deal: { id: null, title: null },
    from: NOBODY,
    to: NOBODY,
    fromValue: null,
    toValue: null,
    fields: [],
    body: null,
    fromAi: false,
    createdAt: "2026-12-24T10:00:00.000Z",
    ...values,
  });
  const deal = { id: "d", title: "Dach" };

  it.each<[string, Partial<HistoryEntry>]>([
    ["hat eine Notiz geschrieben", {}],
    ["hat eine Notiz der KI abgelegt", { fromAi: true }],
    [
      "hat einen Anruf mit Anna Weber festgehalten",
      { kind: "call", contact: { id: "c", name: "Anna Weber" } },
    ],
    ["hat ein Treffen festgehalten", { kind: "meeting" }],
    ["hat eine E-Mail festgehalten", { kind: "email" }],
    ["hat die Firma angelegt", { kind: "created", to: lea }],
    ["hat die Firma angelegt, zuständig ist Ben", { kind: "created", to: ben }],
    [
      "hat die Telefonnummer und den Ort geändert",
      { kind: "edited", fields: ["phone", "city"] },
    ],
    [
      "hat den Stand auf „Kunde“ gesetzt",
      { kind: "state", fromValue: "lead", toValue: "customer" },
    ],
    ["ist jetzt zuständig", { kind: "owner", from: ben, to: lea }],
    ["hat Ben die Zuständigkeit gegeben", { kind: "owner", to: ben }],
    [
      "hat die Zuständigkeit entfernt (vorher Ben)",
      { kind: "owner", from: ben },
    ],
    [
      "hat Anna Weber als Kontakt angelegt",
      { kind: "contact_added", contact: { id: "c", name: "Anna Weber" } },
    ],
    ["hat einen Kontakt gelöscht", { kind: "contact_deleted" }],
    ["hat den Vorgang „Dach“ angelegt", { kind: "deal_created", deal }],
    [
      "hat beim Vorgang „Dach“ den Betrag geändert",
      { kind: "deal_edited", deal, fields: ["amount"] },
    ],
    [
      "hat den Vorgang „Dach“ auf „Verloren“ gesetzt",
      { kind: "deal_phase", deal, toValue: "lost" },
    ],
    [
      "hat den Vorgang „Dach“ übernommen",
      { kind: "deal_owner", deal, to: lea },
    ],
    [
      "hat Ben den Vorgang „Dach“ gegeben",
      { kind: "deal_owner", deal, to: ben },
    ],
    [
      "hat beim Vorgang „Dach“ die Zuständigkeit entfernt (vorher Ben)",
      { kind: "deal_owner", deal, from: ben },
    ],
    ["hat einen Vorgang gelöscht", { kind: "deal_deleted" }],
  ])("%s", (text, values) => {
    expect(historyText(entry(values), "company")).toBe(text);
  });

  it("speaks of a private customer as one", () => {
    expect(historyText(entry({ kind: "created" }), "person")).toBe(
      "hat den Kunden angelegt",
    );
  });
});
