import type { Metadata, Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { unoRouterOnly } from "@/lib/env";
import { OPERATOR } from "../legal/operator";
import { postsNewestFirst } from "./blog/posts";
import { PostList } from "./blog/render";

export const metadata: Metadata = {
  title: "Hilfe",
  description:
    "Antworten zu Osirus: Konto und Altersbestätigung, Pläne und Kontingent, Zahlung über Stripe und Kündigung, Daten und Modellanbieter, Bots, Code und MCP.",
  alternates: { canonical: "/hilfe" },
};

type Entry = { id: string; q: string; a: ReactNode; text: string };

const mail = (subject: string) =>
  `mailto:${OPERATOR.email}?subject=${encodeURIComponent(subject)}`;

const MODELS = unoRouterOnly()
  ? {
      makers: "Anthropic, OpenAI, Google, xAI",
      services: "den Dienst UnoRouter, überwiegend außerhalb der EU",
    }
  : {
      makers: "Anthropic, OpenAI, Google, xAI, Qwen, DeepSeek",
      services:
        "die Dienste NVIDIA, OpenRouter und weitere, überwiegend in den USA",
    };

const SECTIONS: Array<{ title: string; entries: Entry[] }> = [
  {
    title: "Über Osirus",
    entries: [
      {
        id: "anbieter",
        q: "Wer steht hinter Osirus?",
        text: "Osirus ist ein Produkt von ClarityCompassAI, einem Einzelunternehmen von Bärbel Westerop in Moers (Nordrhein-Westfalen). Anschrift, Telefon und E-Mail stehen im Impressum.",
        a: (
          <>
            Osirus ist ein Produkt von {OPERATOR.name}, einem Einzelunternehmen
            von {OPERATOR.owner} in Moers (Nordrhein-Westfalen). Anschrift,
            Telefon und E-Mail stehen im{" "}
            <Link href="/legal/impressum">Impressum</Link>.
          </>
        ),
      },
      {
        id: "modelle",
        q: "Welche Modelle nutzt Osirus, und wo laufen sie?",
        text: `Sprachmodelle verschiedener Hersteller über ${MODELS.services}. Gespeichert wird in Frankfurt. Eine Vereinbarung über Null-Speicherung (Zero Data Retention) mit den Modellanbietern besteht derzeit nicht.`,
        a: (
          <>
            Sprachmodelle verschiedener Hersteller (etwa {MODELS.makers}) über{" "}
            {MODELS.services}. Gespeichert wird in Frankfurt; an den
            Modelldienst geht nur, was eine Anfrage zum Beantworten braucht.
            Eine Vereinbarung über Null-Speicherung (Zero Data Retention) mit
            den Modellanbietern besteht derzeit nicht. Die vollständige Liste:{" "}
            <Link href={"/legal/unterauftragsverarbeiter" as Route}>
              Unterauftragsverarbeiter
            </Link>
            .
          </>
        ),
      },
    ],
  },
  {
    title: "Konto und Anmeldung",
    entries: [
      {
        id: "registrieren",
        q: "Wie lege ich ein Konto an?",
        text: "Mit E-Mail und Passwort oder über GitHub. Vor der ersten Nutzung bestätigst du AGB und Datenschutzerklärung und gibst einmal dein Geburtsdatum an.",
        a: (
          <>
            Mit E-Mail und Passwort oder über GitHub unter{" "}
            <Link href="/auth/sign-up">Konto erstellen</Link>. Vor der ersten
            Nutzung bestätigst du AGB und Datenschutzerklärung und gibst einmal
            dein Geburtsdatum an.
          </>
        ),
      },
      {
        id: "alter",
        q: "Warum fragt Osirus nach meinem Geburtsdatum?",
        text: "Osirus ist ab 18 Jahren. Das Datum prüft nur die Volljährigkeit; gespeichert wird allein die Bestätigung, nicht das Datum.",
        a: "Osirus ist ab 18 Jahren. Das Datum prüft nur die Volljährigkeit; gespeichert wird allein die Bestätigung, nicht das Datum.",
      },
      {
        id: "nutzungsrechte",
        q: "Was darf ich mit den Ergebnissen tun?",
        text: "Alles, was du willst: Antworten, Code und Dateien darfst du in eigenen und kommerziellen Projekten verwenden, ändern und veröffentlichen. Die Regeln stehen in § 9 der AGB, die früher eine eigene Endnutzer-Lizenz waren.",
        a: (
          <>
            Antworten, Code und Dateien darfst du in eigenen und kommerziellen
            Projekten verwenden, ändern und veröffentlichen. Die Regeln stehen
            in{" "}
            <Link href={"/legal/terms#nutzungsrechte" as Route}>
              § 9 der AGB
            </Link>
            ; eine eigene Endnutzer-Lizenz gibt es nicht mehr.
          </>
        ),
      },
      {
        id: "passwort",
        q: "Ich habe mein Passwort vergessen.",
        text: "Über „Passwort vergessen“ auf der Anmeldeseite bekommst du einen Link zum Zurücksetzen per E-Mail.",
        a: (
          <>
            Über <Link href="/auth/forgot-password">Passwort vergessen</Link>{" "}
            bekommst du einen Link zum Zurücksetzen per E-Mail.
          </>
        ),
      },
    ],
  },
  {
    title: "Pläne, Kontingent und Zahlung",
    entries: [
      {
        id: "kostenlos",
        q: "Was ist kostenlos?",
        text: "Agents, Bots und Code mit kostenlosen Modellen, mit einem begrenzten Kontingent, das sich alle fünf Stunden und wöchentlich wieder auffüllt. Es entstehen nie automatisch Kosten.",
        a: (
          <>
            Agents, Bots und Code mit kostenlosen Modellen, mit einem begrenzten
            Kontingent, das sich alle fünf Stunden und wöchentlich wieder
            auffüllt. Es entstehen nie automatisch Kosten. Alle Pläne stehen
            unter <Link href={"/preise" as Route}>Preise</Link>.
          </>
        ),
      },
      {
        id: "kontingent",
        q: "Was passiert, wenn mein Kontingent aufgebraucht ist?",
        text: "Du wartest, bis es sich wieder füllt; die Seitenleiste zeigt, wann. Hast du ab Pro einen eigenen Schlüssel hinterlegt, arbeitet Osirus mit ihm weiter. Antworten aus dem Cache zählen nicht, wiederkehrender Gesprächsverlauf nur zu einem Bruchteil. Es gibt keine Nachzahlung und keine Abrechnung nach Verbrauch.",
        a: "Du wartest, bis es sich wieder füllt; die Seitenleiste zeigt, wann. Hast du ab Pro einen eigenen Schlüssel hinterlegt, arbeitet Osirus mit ihm weiter. Antworten, die bis zu 24 Stunden aus dem Cache kommen („aus dem Cache“ unter der Antwort), zählen nicht; der gleichbleibende Teil eines Gesprächs wird beim Modellanbieter zwischengespeichert und kostet nur einen Bruchteil. Es gibt keine Nachzahlung und keine Abrechnung nach Verbrauch: Du zahlst nie mehr als den Monatspreis deines Plans.",
      },
      {
        id: "eigener-schluessel",
        q: "Kann ich meinen eigenen API-Schlüssel nutzen?",
        text: "Ja, ab Pro: unter Einstellungen → Eigene Schlüssel für OpenRouter, Anthropic, OpenAI, xAI oder Google. Antworten darüber zählen nicht gegen dein Kontingent.",
        a: "Ja, ab Pro (auch in der Testwoche): unter Einstellungen → Eigene Schlüssel für OpenRouter, Anthropic, OpenAI, xAI oder Google. Osirus prüft den Schlüssel, speichert ihn verschlüsselt und antwortet dann zuerst über ihn. Der Anbieter rechnet direkt mit dir ab; diese Antworten zählen nicht gegen dein Osirus-Kontingent.",
      },
      {
        id: "team",
        q: "Gibt es Osirus für Firmen?",
        text: "Ja: Team für 30 € und Business für 60 € je Platz und Monat, ab 2 Plätzen, monatlich kündbar. Jedes Mitglied hat ein eigenes Kontingent und einen eigenen, privaten Bereich; Aufgaben teilt sich das Team, und ist jemand weg, arbeitet die KI daran weiter.",
        a: (
          <>
            Ja: Team für 30 € und Business für 60 € je Platz und Monat, ab 2
            Plätzen, monatlich kündbar. Jedes Mitglied hat ein eigenes
            Kontingent und einen eigenen, privaten Bereich; Aufgaben teilt sich
            das Team, und ist jemand weg, arbeitet die KI daran weiter.{" "}
            <Link href={"/hilfe/blog/team" as Route}>So funktioniert es</Link>.
          </>
        ),
      },
      {
        id: "zahlung",
        q: "Wie bezahle ich, und wann ist mein Plan freigeschaltet?",
        text: "Über Stripe. Der Plan ist freigeschaltet, sobald Stripe die Zahlung bestätigt, in der Regel in Sekunden. Osirus sieht keine Zahlungsdaten.",
        a: "Über Stripe (Karte und weitere Zahlarten). Der Plan ist freigeschaltet, sobald Stripe die Zahlung bestätigt, in der Regel in Sekunden. Osirus sieht und speichert keine Zahlungsdaten.",
      },
      {
        id: "kuendigen",
        q: "Wie kündige ich?",
        text: "Im Kundenportal unter Einstellungen zum Ende des Abrechnungsmonats, oder ohne Anmeldung über „Verträge hier kündigen“.",
        a: (
          <>
            Im Kundenportal unter Einstellungen zum Ende des Abrechnungsmonats,
            oder ohne Anmeldung über{" "}
            <Link href="/kuendigen">Verträge hier kündigen</Link>. Du bekommst
            eine Bestätigung per E-Mail.
          </>
        ),
      },
      {
        id: "rechnung",
        q: "Wo finde ich meine Rechnungen?",
        text: "Im Kundenportal von Stripe, erreichbar über Einstellungen → Abo verwalten.",
        a: "Im Kundenportal von Stripe, erreichbar über Einstellungen → Abo verwalten.",
      },
    ],
  },
  {
    title: "Daten und Sicherheit",
    entries: [
      {
        id: "daten",
        q: "Wo liegen meine Daten, und wer sieht meine Anfragen?",
        text: "Gespeichert wird in Frankfurt (EU). Damit ein Modell antworten kann, geht eine Anfrage an den Dienst dieses Modells, meist in den USA. Osirus trainiert keine Modelle mit deinen Inhalten.",
        a: (
          <>
            Gespeichert wird in Frankfurt (EU). Damit ein Modell antworten kann,
            geht der Inhalt einer Anfrage an den Dienst dieses Modells, meist in
            den USA; welche Dienste das sind, steht unter{" "}
            <Link href={"/legal/unterauftragsverarbeiter" as Route}>
              Unterauftragsverarbeiter
            </Link>
            . Osirus trainiert keine Modelle mit deinen Inhalten.
          </>
        ),
      },
      {
        id: "loeschen",
        q: "Wie lösche ich mein Konto oder lade meine Daten herunter?",
        text: "Unter Einstellungen → Datenschutz: Export als Datei und Löschung des Kontos, sofort und endgültig.",
        a: "Unter Einstellungen → Datenschutz: Export als Datei und Löschung des Kontos, sofort und endgültig, samt deinem Kundendatensatz bei Stripe.",
      },
      {
        id: "unternehmen",
        q: "Gibt es einen AVV für mein Unternehmen?",
        text: "Ja, als Muster unter Rechtliches → AVV, mit TOM und Unterauftragsverarbeitern, auch als PDF.",
        a: (
          <>
            Ja: <Link href={"/legal/avv" as Route}>AVV</Link>,{" "}
            <Link href={"/legal/toms" as Route}>
              technische und organisatorische Maßnahmen
            </Link>{" "}
            und{" "}
            <Link href={"/legal/unterauftragsverarbeiter" as Route}>
              Unterauftragsverarbeiter
            </Link>
            , jeweils auch als PDF.
          </>
        ),
      },
    ],
  },
  {
    title: "Funktionen",
    entries: [
      {
        id: "bots",
        q: "Was können Bots?",
        text: "Ein Bot hat eine feste Rolle und einen eigenen Arbeitsbereich: Er rechnet, schreibt und startet Programme und legt Dateien an, die bis zur nächsten Unterhaltung bleiben.",
        a: "Ein Bot hat eine feste Rolle, einen eigenen Raum mit Gedächtnis und einen eigenen Arbeitsbereich: eine abgeschottete Linux-Umgebung mit Python und Node. Er rechnet, schreibt und startet Programme und legt Dateien an, die bis zur nächsten Unterhaltung bleiben. Die Umgebung schläft, bis ein Befehl sie weckt, und ist kein dauerhaft laufender Desktop; laufende Prozesse enden, wenn sie einschläft. In den bezahlten Plänen ist es ein Cloud-Computer mit vollem Internetzugang: Websites, APIs, Git und beliebige Paketquellen. Im Free-Plan erreicht die Umgebung nur die Paketquellen PyPI und npm. Im Gruppenchat arbeiten mehrere Bots zusammen.",
      },
      {
        id: "code",
        q: "Wie arbeitet Code mit meinem Repository?",
        text: "Du verbindest GitHub, wählst Repository und Branch und beschreibst die Aufgabe. Code arbeitet in einer abgeschotteten Sandbox und schreibt erst nach deiner Freigabe zurück.",
        a: "Du verbindest GitHub, wählst Repository und Branch und beschreibst die Aufgabe. Code arbeitet in einer abgeschotteten Sandbox, führt Tests aus und schreibt erst nach deiner Freigabe zurück, als Branch mit Pull Request.",
      },
      {
        id: "cloud-agents",
        q: "Was ist ein Cloud Agent?",
        text: "Ein Agent mit eigenem Computer in der Cloud. Du gibst ihm ein Ziel und kannst die Seite schließen; er arbeitet weiter und legt dir Bericht, Dateien oder einen Pull Request hin. In den bezahlten Plänen laufen mehrere gleichzeitig, im Free-Plan gibt es eine Demo am Tag.",
        a: (
          <>
            Ein Agent mit eigenem Computer in der Cloud. Du gibst ihm ein Ziel
            und kannst die Seite schließen; er arbeitet weiter und legt dir
            Bericht, Dateien oder einen Pull Request hin. In den bezahlten
            Plänen laufen mehrere gleichzeitig, im Free-Plan gibt es eine Demo
            am Tag.{" "}
            <Link href={"/hilfe/blog/cloud-agents" as Route}>
              Mehr über Cloud Agents
            </Link>
            .
          </>
        ),
      },
      {
        id: "live",
        q: "Was ist Osirus Live?",
        text: "Osirus bedient vor deinen Augen einen Browser in der Cloud, gesteuert mit Text oder Sprache. Du kannst jederzeit übernehmen, und vor allem, was Folgen hat, fragt es dich. Manche Seiten lassen einen automatisch bedienten Browser nicht herein; solche Sperren umgeht Osirus nicht.",
        a: (
          <>
            Osirus bedient vor deinen Augen einen Browser in der Cloud,
            gesteuert mit Text oder Sprache. Du kannst jederzeit übernehmen, und
            vor allem, was Folgen hat, fragt es dich. Manche Seiten lassen einen
            automatisch bedienten Browser nicht herein; solche Sperren umgeht
            Osirus nicht.{" "}
            <Link href={"/hilfe/blog/osirus-live" as Route}>
              Mehr über Osirus Live
            </Link>
            .
          </>
        ),
      },
      {
        id: "mcp",
        q: "Kann ich eigene Werkzeuge (MCP-Server) verbinden?",
        text: "Ja, unter Verbindungen. Jedes Werkzeug prüfst und schaltest du einzeln frei; jeder Aufruf braucht deine Freigabe.",
        a: (
          <>
            Ja, unter Verbindungen. Jedes Werkzeug prüfst und schaltest du
            einzeln frei, und jeder Aufruf braucht deine Freigabe. Anleitung:{" "}
            <Link href={"/docs/mcp" as Route}>MCP-Server verbinden</Link>.
          </>
        ),
      },
      {
        id: "fotos",
        q: "Kann ich Fotos schicken?",
        text: "Ja, in Agents, bei Bots und in Code: Das Bild wird beim Hochladen gelesen, Text darin wörtlich, dann der Inhalt beschrieben.",
        a: "Ja, in Agents, bei Bots und in Code: Das Bild wird beim Hochladen gelesen, Text darin wörtlich, dann der Inhalt beschrieben, und so in der Antwort verwendet.",
      },
    ],
  },
];

export default function HelpPage() {
  const faq = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: SECTIONS.flatMap((section) =>
      section.entries.map((entry) => ({
        "@type": "Question",
        name: entry.q,
        acceptedAnswer: { "@type": "Answer", text: entry.text },
      })),
    ),
  };
  return (
    <article className="legal-body help" lang="de">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faq) }}
      />
      <h1>Hilfe</h1>
      <p className="security-lede">
        Die häufigsten Fragen zu Osirus. Nicht dabei? Schreib an{" "}
        <a href={mail("Frage zu Osirus")}>{OPERATOR.email}</a>; wir antworten in
        der Regel innerhalb von zwei Werktagen. Den Betriebszustand zeigt die{" "}
        <Link href={"/status" as Route}>Statusseite</Link>.
      </p>
      <section aria-label="Blog" className="help-blog">
        <h2>Blog</h2>
        <p>
          Was Osirus kann und wie es funktioniert, Funktion für Funktion
          erklärt.
        </p>
        <PostList posts={postsNewestFirst().slice(0, 3)} headingLevel={3} />
        <p>
          <Link href={"/hilfe/blog" as Route}>Alle Beiträge im Blog</Link>
        </p>
      </section>
      {SECTIONS.map((section) => (
        <section key={section.title} aria-label={section.title}>
          <h2>{section.title}</h2>
          {section.entries.map((entry) => (
            <details key={entry.id} id={entry.id} className="help-entry">
              <summary>{entry.q}</summary>
              <p>{entry.a}</p>
            </details>
          ))}
        </section>
      ))}
    </article>
  );
}
