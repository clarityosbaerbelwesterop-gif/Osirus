// The demo project for Code (customer review 2026-12-01): a new account can
// try Code without connecting GitHub. The repository is created from these
// files inside the run's sandbox; there is no remote, so nothing is pushed
// and no pull request is opened. The diff and the test runs are shown as
// for any repository.
//
// One test fails on purpose: brutto() taxes the amount before the
// discount. "Finde und behebe den Fehler" is a real task with a check.

/** The repository value the Code page sends for the demo project. */
export const DEMO_REPOSITORY = "osirus:demo";

export const DEMO_TASK =
  "Die Tests schlagen fehl. Finde den Fehler in rechnung.js, behebe ihn und lass die Tests laufen.";

export const DEMO_LABEL = "Demo-Projekt (ohne GitHub)";

export const DEMO_FILES: Array<{ path: string; content: string }> = [
  {
    path: "README.md",
    content: `# Demo-Projekt: Rechnung

Ein kleines Beispielprojekt, mit dem du Osirus Code ohne GitHub ausprobieren
kannst. \`npm test\` führt die Tests aus; einer davon schlägt fehl.

Bitte Osirus zum Beispiel: „Finde den Fehler, den die Tests zeigen, und
behebe ihn.“ Du siehst dann jeden Schritt, den Diff und die Testergebnisse.
`,
  },
  {
    path: "package.json",
    content: `${JSON.stringify(
      {
        name: "osirus-demo-rechnung",
        version: "1.0.0",
        private: true,
        type: "module",
        scripts: { test: "node --test" },
      },
      null,
      2,
    )}\n`,
  },
  {
    path: "rechnung.js",
    content: `// Rechnung: Netto, Rabatt und Mehrwertsteuer einer Bestellung, in Cent.

/** Summe der Posten (Menge × Einzelpreis). */
export function netto(posten) {
  return posten.reduce((summe, p) => summe + p.menge * p.preisCent, 0);
}

/** Rabatt in Prozent auf den Nettobetrag, auf ganze Cent gerundet. */
export function rabatt(nettoCent, prozent) {
  if (prozent < 0 || prozent > 100)
    throw new RangeError("Der Rabatt muss zwischen 0 und 100 % liegen.");
  return Math.round((nettoCent * prozent) / 100);
}

/** Bruttobetrag: Netto abzüglich Rabatt, zuzüglich Mehrwertsteuer. */
export function brutto(posten, { rabattProzent = 0, steuersatz = 19 } = {}) {
  const summe = netto(posten);
  const nachRabatt = summe - rabatt(summe, rabattProzent);
  const steuer = Math.round((summe * steuersatz) / 100);
  return nachRabatt + steuer;
}
`,
  },
  {
    path: "rechnung.test.js",
    content: `import assert from "node:assert/strict";
import { test } from "node:test";
import { brutto, netto, rabatt } from "./rechnung.js";

const bestellung = [
  { menge: 2, preisCent: 1000 },
  { menge: 1, preisCent: 500 },
];

test("Netto ist die Summe der Posten", () => {
  assert.equal(netto(bestellung), 2500);
});

test("Rabatt wird auf ganze Cent gerundet", () => {
  assert.equal(rabatt(2500, 10), 250);
  assert.equal(rabatt(999, 15), 150);
});

test("Ohne Rabatt: Netto plus 19 % Mehrwertsteuer", () => {
  assert.equal(brutto(bestellung), 2975);
});

test("Mit Rabatt wird die Steuer auf den rabattierten Betrag berechnet", () => {
  // 2500 − 10 % = 2250 Cent, plus 19 % = 2677,5 → 2678 Cent
  assert.equal(brutto(bestellung, { rabattProzent: 10 }), 2678);
});
`,
  },
];
