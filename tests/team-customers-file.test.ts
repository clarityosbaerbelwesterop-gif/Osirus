import { describe, expect, it } from "vitest";
import { cellValue, csvLine, decodeCsv, parseCsv } from "../src/lib/teams/csv";
import {
  matchColumns,
  stateOf,
  type FileField,
} from "../src/lib/teams/customer-columns";
import {
  columnsProblem,
  openCustomerFile,
  readCustomers,
} from "../src/lib/teams/customer-file";

// Files of customers as other programs write them: read without a loss, or
// refused with a sentence that says which line and what about it.

const bytes = (text: string) => new TextEncoder().encode(text);

describe("the text of a file", () => {
  it("is read as UTF-8 and as Windows used to write it", () => {
    expect(decodeCsv(bytes("Müller & Söhne; 5 €"))).toBe("Müller & Söhne; 5 €");
    expect(
      decodeCsv(
        new Uint8Array([0x4d, 0xfc, 0x6c, 0x6c, 0x65, 0x72, 0x3b, 0x80]),
      ),
    ).toBe("Müller;€");
  });

  it("is refused when it is a workbook", () => {
    expect(
      decodeCsv(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06])),
    ).toBeNull();
  });
});

describe("rows and cells", () => {
  const rows = (text: string) => parseCsv(text).rows;

  it.each([
    ["semicolons", "a;b\n1;2"],
    ["commas", "a,b\n1,2"],
    ["tabs", "a\tb\n1\t2"],
    ["Windows line breaks", "a;b\r\n1;2\r\n"],
    ["old line breaks", "a;b\r1;2"],
    ["a mark at the start", "\uFEFFa;b\n1;2"],
    ["a line that names the separator", "sep=;\r\na;b\r\n1;2"],
    ["quotation marks around everything", '"a";"b"\n"1";"2"'],
  ])("are told apart with %s", (_, text) => {
    expect(rows(text)).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("keep separators, line breaks and quotation marks inside a cell", () => {
    expect(
      rows(
        'Firma;Notiz\nMeier;"Tür; Fenster\r\nund ""Rahmen"""\nZum "Anker";x',
      ),
    ).toEqual([
      ["Firma", "Notiz"],
      ["Meier", 'Tür; Fenster\r\nund "Rahmen"'],
      ['Zum "Anker"', "x"],
    ]);
  });

  it("are not cut at commas that belong to a name or an amount", () => {
    expect(rows("Umsatz, netto, 2024;Firma\n12,5;Meier\n3,1;Kunz")[0]).toEqual([
      "Umsatz, netto, 2024",
      "Firma",
    ]);
    expect(rows("Firma\nMeier, Kunz & Co\n")).toEqual([
      ["Firma"],
      ["Meier, Kunz & Co"],
    ]);
  });

  it("say where a quotation mark never ends", () => {
    expect(parseCsv('Firma;Ort\nMeier;Kiel\n"Anker;Lübeck\nKunz;Bonn')).toEqual(
      {
        rows: [
          ["Firma", "Ort"],
          ["Meier", "Kiel"],
          ["Anker;Lübeck\nKunz;Bonn"],
        ],
        openQuote: 3,
      },
    );
  });
});

describe("a file for a spreadsheet", () => {
  const FORMULAS = [
    '=HYPERLINK("https://example.org";"hier")',
    "+49 451 5550100",
    "-1+1",
    "@SUM(A1)",
    "\t=1",
    "\r=1",
    "\n=1",
    "＝1+1",
    "＠SUM(A1)",
    "'=1",
    "''-x",
  ];

  it("holds nothing the spreadsheet would work out", () => {
    for (const text of FORMULAS) {
      const [[cell]] = parseCsv(csvLine([text, "x"])).rows as [[string]];
      expect(cell.startsWith("'"), text).toBe(true);
    }
  });

  it("gives back exactly what went in", () => {
    const cells = [
      ...FORMULAS,
      "Müller & Söhne",
      'Der "Anker"; Kiel',
      "zwei\nZeilen",
      "'Ganz normal'",
      "1,5",
      "",
      " mit Rand ",
    ];
    expect(parseCsv(csvLine(cells)).rows[0]!.map(cellValue)).toEqual(cells);
  });
});

/** What the names of the columns are taken for, with fitting contents. */
function matched(header: string, line: string) {
  const names = header.split(";");
  return Object.fromEntries(
    matchColumns(names, [line.split(";")]).map((field, index) => [
      names[index],
      field,
    ]),
  );
}

describe("what a column is", () => {
  it("is known from German names", () => {
    expect(
      matched(
        "Firma;Ansprechpartner;Funktion;Telefon;Mobil;E-Mail-Adresse;Webseite;Straße;PLZ;Ort;Bemerkung;Kunden-Nr.;Umsatz",
        "Meier;Ina Meier;Chefin;0451 1234;0170 1234;a@b.example;meier.example;Weg 1;23552;Lübeck;nett;17;5",
      ),
    ).toEqual({
      Firma: "company",
      Ansprechpartner: "contact",
      Funktion: "jobTitle",
      Telefon: "contactPhone",
      Mobil: "contactNote",
      "E-Mail-Adresse": "contactEmail",
      Webseite: "website",
      Straße: "note",
      PLZ: "note",
      Ort: "city",
      Bemerkung: "note",
      "Kunden-Nr.": "note",
      Umsatz: null,
    });
  });

  it("is known from English names", () => {
    expect(
      matched(
        "First Name;Last Name;Email;Phone Number;Company Name;Website URL;City;Lifecycle Stage;Contact owner;Record ID",
        "Ina;Meier;a@b.example;0451 1234;Meier;meier.example;Kiel;Lead;Tom;17",
      ),
    ).toEqual({
      "First Name": "firstName",
      "Last Name": "lastName",
      Email: "contactEmail",
      "Phone Number": "contactPhone",
      "Company Name": "company",
      "Website URL": "website",
      City: "city",
      "Lifecycle Stage": "state",
      "Contact owner": null,
      "Record ID": null,
    });
  });

  it("depends on the columns next to it", () => {
    expect(matched("Name;E-Mail;Handy", "Meier;a@b.example;0170 1234")).toEqual(
      {
        Name: "company",
        "E-Mail": "email",
        Handy: "phone",
      },
    );
    expect(matched("Firma;Name;E-Mail", "Meier;Ina;a@b.example")).toEqual({
      Firma: "company",
      Name: "contact",
      "E-Mail": "contactEmail",
    });
    expect(matched("Name;Vorname", "Meier;Ina")).toEqual({
      Name: "lastName",
      Vorname: "firstName",
    });
    expect(
      matched(
        "Firma;Firmen-E-Mail;Kontakt E-Mail;Zentrale Telefon;Kontaktperson",
        "Meier;a@b.example;c@b.example;0451 1234;Ina",
      ),
    ).toEqual({
      Firma: "company",
      "Firmen-E-Mail": "email",
      "Kontakt E-Mail": "contactEmail",
      "Zentrale Telefon": "phone",
      Kontaktperson: "contact",
    });
  });

  it("is not believed when the contents say otherwise", () => {
    expect(
      matched(
        "Firma;E-Mail-Typ;Status;Telefon Art;Fax",
        "Meier;SMTP;gesperrt;Büro;",
      ),
    ).toEqual({
      Firma: "company",
      "E-Mail-Typ": null,
      Status: null,
      "Telefon Art": null,
      Fax: null,
    });
  });

  it("is chosen once, and names are needed", () => {
    expect(columnsProblem(["company", "phone", null, "phone"])).toBe(
      "„Telefon der Firma“ ist für mehrere Spalten gewählt. Behalte eine davon.",
    );
    expect(columnsProblem(["email", null])).toMatch(
      /^Sag noch, in welcher Spalte die Namen stehen/,
    );
    for (const field of ["company", "contact", "lastName"] as FileField[])
      expect(columnsProblem([field, "note", "note"])).toBeNull();
  });

  it.each([
    ["Lead", "lead"],
    ["INTERESSENT", "lead"],
    ["Bestandskunde", "customer"],
    ["aktiver Kunde", "customer"],
    ["Ehemaliger Kunde", "former"],
    ["Ex-Kunde", "former"],
    ["VIP", null],
  ])("a state is meant by „%s“", (text, state) => {
    expect(stateOf(text)).toBe(state);
  });
});

/** From the text of a file to its customers, as the page does it. */
function read(text: string, columns?: (FileField | null)[]) {
  const file = openCustomerFile(text);
  if ("problem" in file) throw new Error(file.problem);
  return readCustomers(
    file,
    columns ??
      matchColumns(
        file.header,
        file.rows.map((row) => row.cells),
      ),
  );
}

describe("customers from lines", () => {
  it("gathers the people of a company from several lines", () => {
    const { customers, errors, hints } = read(
      [
        "Firma;Webseite;Ort;Stand;Kontakt;Funktion;E-Mail;Telefon",
        "Hansen & Partner;hansen.example;Lübeck;Kunde;Birte Hansen;Inhaberin;Birte@Hansen.example;0451 1",
        "HANSEN & PARTNER;;;;Tom Fuhrmann;;;0451 222",
        "Hansen & Partner;www.hansen.example/kontakt;Lübeck;;Birte Hansen;;;0451 1",
        "Hansen & Partner;;Kiel;Interessent;;;;",
      ].join("\n"),
    );
    expect(errors).toEqual([]);
    expect(hints).toEqual([]);
    expect(customers).toMatchObject([
      {
        kind: "company",
        name: "Hansen & Partner",
        website: "https://hansen.example",
        city: "Lübeck",
        state: "customer",
        contacts: [
          {
            name: "Birte Hansen",
            jobTitle: "Inhaberin",
            email: "birte@hansen.example",
            phone: "0451 1",
          },
          { name: "Tom Fuhrmann", email: null, phone: "0451 222" },
        ],
      },
      // Another town is another branch.
      { name: "Hansen & Partner", city: "Kiel", state: "lead", contacts: [] },
    ]);
  });

  it("makes a private customer of somebody without a company", () => {
    const { customers } = read(
      "Vorname;Nachname;Firma;Webseite;E-Mail;Telefon Firma;Ort;Position\n" +
        "Ina;Meier;;ina.example;ina@example.org;0451 999;Kiel;Ärztin\n" +
        "Tom;Kunz;Kunz GmbH;;;;;",
    );
    expect(customers).toMatchObject([
      {
        kind: "person",
        name: "Ina Meier",
        jobTitle: "Ärztin",
        website: null,
        email: "ina@example.org",
        phone: "0451 999",
        city: "Kiel",
        // No field for it, but not lost.
        note: "Website: https://ina.example",
        contacts: [],
      },
      { kind: "company", name: "Kunz GmbH", contacts: [{ name: "Tom Kunz" }] },
    ]);
  });

  it("gives an address without a name to the company", () => {
    const { customers } = read(
      "Firma;Kontakt;E-Mail;Telefon;Funktion\n" +
        "Kunz GmbH;;info@kunz.example;0451 1234;Einkauf\n" +
        "Meier;Ina Meier;ina@meier.example;;",
    );
    expect(customers[0]).toMatchObject({
      email: "info@kunz.example",
      phone: "0451 1234",
      note: "Funktion: Einkauf",
      contacts: [],
    });
    expect(customers[1]).toMatchObject({
      email: null,
      contacts: [{ email: "ina@meier.example" }],
    });
  });

  it("keeps what has no field of its own as lines of the note", () => {
    const { customers } = read(
      "Firma;Bemerkung;Straße;PLZ;Fax\nKunz GmbH;Zahlt pünktlich.;Weg 1;23552;-",
    );
    expect(customers[0]!.note).toBe(
      "Zahlt pünktlich.\nStraße: Weg 1\nPLZ: 23552",
    );
  });

  it("says when two lines disagree, and keeps both notes", () => {
    const { customers, hints } = read(
      "Firma;Telefon;Stand;Notiz\n" +
        "Kunz GmbH;0451 1234;Kunde;Erste Notiz\n" +
        "Kunz GmbH;(0451) 12-34;Kunde;Erste Notiz\n" +
        "Kunz GmbH;040 99999;Ehemalig;Zweite Notiz",
    );
    expect(customers).toMatchObject([
      {
        phone: "0451 1234",
        state: "customer",
        note: "Erste Notiz\n\nZweite Notiz",
      },
    ]);
    expect(hints).toEqual([
      {
        line: 4,
        text: "Zu „Kunz GmbH“ (auch in Zeile 2) gibt es zwei Angaben bei „Telefon der Firma“. Es bleibt bei der ersten.",
      },
      {
        line: 4,
        text: "Zu „Kunz GmbH“ (auch in Zeile 2) gibt es zwei Angaben bei „Stand“. Es bleibt bei der ersten.",
      },
    ]);
  });

  it("names the line and what is wrong with it", () => {
    const { errors } = read(
      [
        "Firma;Kontakt;E-Mail;Website;Stand;Ort",
        "Kunz GmbH;;info@kunz;;Kunde;Kiel",
        "",
        ";;wer@ist.example;;;",
        "Meier;Ina;a@b.example, c@d.example;kein Netz;VIP;",
        `${"x".repeat(161)};;;;;`,
        "Zu viel;;;;;;Reste",
        ";;;;;",
        "- ;n/a;k. A.;;;",
      ].join("\n"),
      ["company", "contact", "contactEmail", "website", "state", "city"],
    );
    expect(errors).toEqual([
      { line: 2, text: "„info@kunz“ ist keine E-Mail-Adresse." },
      {
        line: 4,
        text: "Hier fehlt der Name: Es steht weder eine Firma noch ein Kontakt da.",
      },
      { line: 5, text: "„kein Netz“ ist keine Website." },
      {
        line: 5,
        text: "„a@b.example, c@d.example“ sind mehrere E-Mail-Adressen. Hier passt nur eine.",
      },
      {
        line: 5,
        text: "„VIP“ ist kein Stand. Es gibt Interessent, Kunde und Ehemalig.",
      },
      { line: 6, text: "„Firma“ ist hier länger als 160 Zeichen." },
      {
        line: 7,
        text: "Hier stehen mehr Felder als in der Kopfzeile. Oft fehlen Anführungszeichen um einen Text, in dem das Trennzeichen vorkommt.",
      },
    ]);
  });

  it.each([
    ["", "In dieser Datei steht nichts."],
    ["\n;;\n", "In dieser Datei steht nichts."],
    ["Firma;Ort\n", "Unter den Spaltennamen steht in dieser Datei nichts."],
    [
      'Firma\n"Anker\nKunz',
      "In Zeile 2 beginnt ein Anführungszeichen, das nirgends endet. Ergänze oder entferne es in der Datei.",
    ],
    [
      `Firma\n${"Kunz\n".repeat(2_001)}`,
      "Die Datei hat 2.001 Zeilen. Auf einmal gehen höchstens 2.000. Teile sie auf.",
    ],
  ])("says what is wrong with a file as a whole (%#)", (text, problem) => {
    expect(openCustomerFile(text)).toEqual({ problem });
  });

  it("takes 2.000 lines, and is quick about it", () => {
    const line = (n: number) =>
      `Firma ${n % 700};Person ${n};p${n}@firma.example;0451 ${n}000;Notiz ${n}`;
    const text = `Firma;Kontakt;E-Mail;Telefon;Notiz\n${Array.from(
      { length: 2_000 },
      (_, n) => line(n),
    ).join("\n")}`;
    const start = performance.now();
    const { customers, errors } = read(text);
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(errors).toEqual([]);
    expect(customers).toHaveLength(700);
    expect(customers.flatMap((one) => one.contacts)).toHaveLength(2_000);
  });
});
