// The blog under Hilfe: what Osirus can do and how it works, one article
// per capability. Articles are data, not markup: the page renders them, the
// reading time is counted from them, and a test follows every link.
//
// Inline text understands two things: [Text](/pfad) for a link and
// **Text** for a name the reader will see on screen.
//
// An article describes what a customer can use today. A capability that is
// not released does not get an article before it is.

export type Block =
  { p: string } | { steps: string[] } | { list: string[] } | { note: string };

export type Section = { heading: string; blocks: Block[] };

export type Post = {
  slug: string;
  title: string;
  /** One or two sentences: the list entry and the page description. */
  summary: string;
  /** The day it was published, ISO. */
  date: string;
  topic:
    | "Überblick"
    | "Pläne"
    | "Code"
    | "Cloud Agents"
    | "Live"
    | "Bots"
    | "Team"
    | "Sicherheit";
  /** Who can use it, in the words of the pricing page. */
  plans: string;
  intro: string;
  sections: Section[];
  /** Slugs of articles worth reading next. */
  related: string[];
};

export const POSTS: Post[] = [
  {
    slug: "agents-code-bots-ueberblick",
    title: "Agents, Code und Bots: was Osirus für dich erledigt",
    summary:
      "Drei Bereiche, ein Grundsatz: Osirus arbeitet selbstständig, und nach außen geht nichts ohne deine Freigabe. Ein Überblick mit Beispielen.",
    date: "2026-12-24",
    topic: "Überblick",
    plans: "In allen Plänen",
    intro:
      "Osirus ist ein Arbeitsplatz mit drei Bereichen. In jedem beschreibst du, was du brauchst, und Osirus erledigt es Schritt für Schritt. Dieser Beitrag zeigt, welcher Bereich wofür gedacht ist und wie du anfängst.",
    sections: [
      {
        heading: "Agents: Fragen, Recherche, Texte",
        blocks: [
          {
            p: "In **Agents** stellst du eine Frage oder gibst einen Auftrag. Osirus sucht bei Bedarf im Netz, liest die Quellen und nennt sie in der Antwort, damit du nachprüfen kannst, woher eine Aussage stammt. Du kannst Dateien und Fotos anhängen; Text in einem Foto wird wörtlich gelesen.",
          },
          {
            list: [
              "„Fasse diesen Vertrag zusammen und nenne alle Fristen.“",
              "„Vergleiche drei Anbieter für unsere Buchhaltung, mit Quellen.“",
              "„Schreib eine Antwort auf diese E-Mail, freundlich und kurz.“",
            ],
          },
        ],
      },
      {
        heading: "Code: Aufgaben in deinem Repository",
        blocks: [
          {
            p: "In **Code** verbindest du GitHub, wählst Repository und Branch und beschreibst die Aufgabe. Osirus arbeitet in einer abgeschotteten Sandbox, lässt die Tests laufen und zeigt dir jede Änderung. Zu GitHub zurück geht erst etwas, wenn du es erlaubst. Mehr dazu: [Code: von der Aufgabe zum Pull Request](/hilfe/blog/code-aufgabe-bis-pull-request).",
          },
        ],
      },
      {
        heading: "Bots: feste Rollen für wiederkehrende Arbeit",
        blocks: [
          {
            p: "Ein Bot ist ein Teammitglied mit einer festen Rolle, etwa für Recherche, Texte oder Auswertungen. Er hat einen eigenen Raum und einen eigenen Arbeitsbereich, in dem er rechnet, Programme startet und Dateien ablegt. Auf Wunsch meldet er sich zu festen Zeiten von selbst. Mehr dazu: [Bots: Teammitglieder mit fester Rolle](/hilfe/blog/bots-teammitglieder).",
          },
        ],
      },
      {
        heading: "Und wenn die Arbeit größer wird",
        blocks: [
          {
            list: [
              "[Cloud Agents](/hilfe/blog/cloud-agents) arbeiten an einem Ziel weiter, auch wenn du die Seite schließt.",
              "[Live](/hilfe/blog/osirus-live) bedient vor deinen Augen einen Browser in der Cloud.",
              "[Team](/hilfe/blog/team) ist der gemeinsame Arbeitsplatz für eine Firma, mit Vertretung durch die KI.",
            ],
          },
        ],
      },
      {
        heading: "Was überall gilt",
        blocks: [
          {
            list: [
              "Nichts geht ohne deine Freigabe nach außen: keine E-Mail, kein Eintrag, kein Schreiben in dein Repository. [So funktionieren Freigaben](/hilfe/blog/freigaben).",
              "Gespeichert wird in Frankfurt. Osirus trainiert keine Modelle mit deinen Inhalten.",
              "Der kostenlose Plan kostet nie automatisch etwas. Ist das Kontingent aufgebraucht, füllt es sich alle fünf Stunden und wöchentlich wieder auf.",
              "Ab Pro kannst du [eigene Schlüssel](/hilfe/blog/eigene-schluessel) hinterlegen und über dein eigenes Modellkonto arbeiten.",
            ],
          },
        ],
      },
      {
        heading: "So fängst du an",
        blocks: [
          {
            steps: [
              "Lege ein [Konto](/auth/sign-up) an, mit E-Mail und Passwort oder über GitHub.",
              "Stell in **Agents** eine erste Frage.",
              "Probiere **Code** mit dem **Demo-Projekt (ohne GitHub)** aus. Es enthält einen Fehler, den Osirus findet und behebt.",
              "Lege unter **Bots** einen Bot an und gib ihm eine Rolle.",
            ],
          },
          {
            p: "Was die Pläne enthalten, steht unter [Preise](/preise).",
          },
        ],
      },
    ],
    related: ["freigaben", "code-aufgabe-bis-pull-request"],
  },
  {
    slug: "eigene-schluessel",
    title: "Eigene Schlüssel: dein Modellkonto in Osirus nutzen",
    summary:
      "Ab Pro hinterlegst du den Schlüssel deines eigenen Modellkontos. Antworten darüber zählen nicht gegen dein Kontingent; den Verbrauch zahlst du direkt bei deinem Anbieter.",
    date: "2026-12-24",
    topic: "Pläne",
    plans: "Ab Pro",
    intro:
      "Jeder bezahlte Plan enthält ein Kontingent für Modelle. Wer mehr braucht oder ein bestimmtes Modell über das eigene Konto nutzen will, hinterlegt einen eigenen Schlüssel. Osirus bleibt dein Arbeitsplatz; das Modell rechnet dein Anbieter mit dir ab.",
    sections: [
      {
        heading: "Was du davon hast",
        blocks: [
          {
            list: [
              "Antworten über deinen Schlüssel zählen nicht gegen dein Kontingent in Osirus.",
              "Du zahlst den Verbrauch direkt bei deinem Anbieter, zu dessen Preisen.",
              "Der Schlüssel gilt in Agents, bei Bots, in Code, bei Cloud Agents und in Live.",
              "Ist dein Kontingent aufgebraucht, arbeitet Osirus mit deinem Schlüssel weiter. Nur was schon auf einem Modell deines Plans läuft, wartet, bis sich das Kontingent erneuert.",
            ],
          },
        ],
      },
      {
        heading: "Diese Anbieter kannst du verbinden",
        blocks: [
          {
            p: "OpenRouter, Anthropic, OpenAI, xAI und Google. Mit einem Schlüssel von OpenRouter erreichst du Modelle vieler Hersteller über ein einziges Konto.",
          },
        ],
      },
      {
        heading: "So richtest du es ein",
        blocks: [
          {
            steps: [
              "Öffne **Einstellungen → Eigene Schlüssel**.",
              "Such dir den Anbieter aus. **Schlüssel holen** führt dich direkt auf die richtige Seite in deinem Konto dort.",
              "Füge den Schlüssel ein und speichere ihn.",
              "Wähle in der Modellauswahl ein Modell deines Anbieters.",
            ],
          },
        ],
      },
      {
        heading: "Wie Osirus mit deinem Schlüssel umgeht",
        blocks: [
          {
            p: "Der Schlüssel wird verschlüsselt gespeichert (AES-256-GCM). Nach dem Speichern siehst du nur noch seine letzten vier Zeichen und wann er zuletzt genutzt wurde. Er steht in keinem Protokoll und wird keinem Modell gezeigt. Du kannst ihn jederzeit ersetzen oder löschen.",
          },
        ],
      },
      {
        heading: "Wenn etwas nicht klappt",
        blocks: [
          {
            p: "Lehnt dein Anbieter den Schlüssel ab, ist dein Guthaben dort aufgebraucht oder begrenzt er gerade deine Anfragen, sagt Osirus dir genau das und was du tun kannst. Osirus wechselt in dem Fall nicht von sich aus auf ein anderes Modell: Welches Modell rechnet, entscheidest du.",
          },
          {
            note: "Der kostenlose Plan arbeitet mit den kostenlosen Modellen. Eigene Schlüssel gehören zu allen bezahlten Plänen; was diese sonst enthalten, steht unter [Preise](/preise).",
          },
        ],
      },
    ],
    related: ["agents-code-bots-ueberblick", "code-aufgabe-bis-pull-request"],
  },
  {
    slug: "code-aufgabe-bis-pull-request",
    title: "Code: von der Aufgabe zum Pull Request",
    summary:
      "Du beschreibst die Aufgabe, Osirus arbeitet in einer abgeschotteten Sandbox, prüft sich selbst und liefert einen Pull Request. Wie viel es ohne Rückfrage tun darf, bestimmst du.",
    date: "2026-12-24",
    topic: "Code",
    plans: "In allen Plänen",
    intro:
      "Code ist für Arbeit in einem Repository gedacht: einen Fehler beheben, eine Funktion ergänzen, Tests schreiben, aufräumen. Du gibst die Aufgabe ab wie an eine Kollegin und bekommst ein geprüftes Ergebnis zurück.",
    sections: [
      {
        heading: "So läuft eine Aufgabe ab",
        blocks: [
          {
            steps: [
              "Verbinde GitHub unter **Verbindungen** und wähle in **Code** Repository und Branch.",
              "Beschreibe die Aufgabe: was sich ändern soll und woran man erkennt, dass es fertig ist.",
              "Osirus liest den Code, plant, ändert Dateien und lässt die Tests laufen. Jeden Schritt kannst du aufklappen: Befehl, Ausgabe und Änderung.",
              "Am Ende prüft Osirus sein Ergebnis selbst und bessert bis zu dreimal nach, wenn eine Prüfung fehlschlägt.",
              "Du bekommst einen Abschlussbericht: was geändert wurde, was geprüft wurde und was offen ist.",
            ],
          },
        ],
      },
      {
        heading: "Du bestimmst, wie viel ohne Rückfrage geht",
        blocks: [
          {
            list: [
              "**Mit Freigabe**: Osirus fragt vor jeder Dateiänderung, vor jedem Befehl und bevor etwas zu GitHub zurückgeschrieben wird. Lesen geht ohne Rückfrage.",
              "**Änderungen erlauben**: Dateien ändert Osirus ohne Rückfrage. Löschen, Umbenennen, Befehle und das Zurückschreiben zu GitHub fragen weiter.",
              "**Autonom**: Osirus arbeitet ohne Rückfragen in seiner Sandbox, auch wenn du die Seite verlässt, und liefert am Ende einen Pull Request auf einem neuen Branch, nie direkt auf main.",
            ],
          },
          {
            p: "In jeder Stufe gilt: Zusammengeführt wird nichts von selbst. Ob ein Pull Request in deinen Hauptzweig kommt, entscheidest du in GitHub.",
          },
        ],
      },
      {
        heading: "Was die Sandbox schützt",
        blocks: [
          {
            p: "Die Sandbox ist ein abgeschotteter Rechner in der Cloud, der nur für diese Aufgabe startet. Dein Repository wird dorthin kopiert; dein eigener Rechner bleibt unberührt. Ist die Aufgabe abgeschlossen, wird die Sandbox gelöscht.",
          },
        ],
      },
      {
        heading: "Ohne GitHub ausprobieren",
        blocks: [
          {
            p: "Wähle als Repository das **Demo-Projekt (ohne GitHub)**. Es enthält einen absichtlich eingebauten Fehler. Osirus findet ihn, behebt ihn und lässt die Tests laufen. Dabei wird nichts veröffentlicht.",
          },
        ],
      },
      {
        heading: "So schreibst du gute Aufgaben",
        blocks: [
          {
            list: [
              "Ein Ziel pro Aufgabe. Zwei kleine Aufgaben werden besser als eine große.",
              "Nenne das erwartete Verhalten: „Nach dem Speichern bleibt die Sortierung erhalten.“",
              "Sag, was nicht angefasst werden soll, etwa eine Schnittstelle, auf die andere bauen.",
              "Gibt es Tests, erwähne sie. Gibt es keine, bitte um einen Test für die Änderung.",
            ],
          },
        ],
      },
    ],
    related: ["freigaben", "eigene-schluessel"],
  },
  {
    slug: "bots-teammitglieder",
    title: "Bots: Teammitglieder mit fester Rolle",
    summary:
      "Ein Bot übernimmt eine Rolle, arbeitet in einem eigenen Raum und meldet sich auf Wunsch zu festen Zeiten von selbst. Was er nach außen tut, gibst du frei.",
    date: "2026-12-24",
    topic: "Bots",
    plans: "In allen Plänen",
    intro:
      "Manche Arbeit kommt jede Woche wieder: Zahlen auswerten, Anfragen vorbereiten, Neuigkeiten zusammenfassen. Dafür sind Bots da. Du erklärst die Rolle einmal und gibst die Arbeit danach einfach ab.",
    sections: [
      {
        heading: "Was einen Bot ausmacht",
        blocks: [
          {
            p: "Ein Bot hat eine feste Rolle, die du ihm gibst, zum Beispiel Recherche, Kundenantworten oder Auswertungen. Er hat einen eigenen Raum, in dem ihr schreibt, und einen eigenen Arbeitsbereich: eine abgeschottete Linux-Umgebung mit Python und Node. Dort rechnet er, startet Programme und legt Dateien an, die bis zur nächsten Unterhaltung bleiben.",
          },
        ],
      },
      {
        heading: "Routinen: der Bot meldet sich zuerst",
        blocks: [
          {
            p: "Du legst fest, wann ein Bot von selbst arbeitet, etwa jeden Montag um acht. Zur geplanten Zeit erledigt er die Aufgabe und schreibt dir das Ergebnis in seinen Raum. Jede geplante Zeit ergibt genau eine Nachricht, auch wenn es einmal hakt.",
          },
        ],
      },
      {
        heading: "Lesen darf er, handeln erst nach deiner Freigabe",
        blocks: [
          {
            p: "Unter **Verbindungen** gibst du frei, worauf deine Bots zugreifen dürfen. Lesen darf ein Bot dort selbstständig, auch in mehreren Schritten hintereinander. Will er etwas ändern oder senden, bekommst du eine Freigabekarte, die genau zeigt, was passieren würde.",
          },
          {
            p: "Hast du zugestimmt und es dir anders überlegt, kannst du die Freigabe zehn Sekunden lang zurücknehmen. Erst danach führt der Bot die Aktion aus. Mehr dazu: [Freigaben](/hilfe/blog/freigaben).",
          },
        ],
      },
      {
        heading: "Schreiben oder sprechen",
        blocks: [
          {
            p: "Du schreibst mit einem Bot wie in einem Messenger und kannst Dateien und Fotos schicken. Über **Anrufen** sprichst du mit ihm, wenn dir das lieber ist.",
          },
        ],
      },
      {
        heading: "Ein guter erster Bot",
        blocks: [
          {
            steps: [
              "Gib ihm eine Rolle in einem Satz: „Du bereitest jeden Montag unsere Verkaufszahlen der Vorwoche auf.“",
              "Sag ihm, wie das Ergebnis aussehen soll: Länge, Ton, was zuerst steht.",
              "Lass ihn die Aufgabe einmal im Gespräch erledigen und verbessere, was nicht passt.",
              "Mach daraus eine Routine, wenn das Ergebnis stimmt.",
            ],
          },
        ],
      },
    ],
    related: ["freigaben", "agents-code-bots-ueberblick"],
  },
  {
    slug: "freigaben",
    title: "Freigaben: nichts geht ohne dich nach außen",
    summary:
      "Osirus liest und arbeitet selbstständig. Sobald etwas dein Konto verlässt oder sich nicht zurücknehmen lässt, entscheidest du, und zwar über genau die Aktion, die dir gezeigt wird.",
    date: "2026-12-24",
    topic: "Sicherheit",
    plans: "In allen Plänen",
    intro:
      "Ein Assistent, der selbstständig arbeitet, ist nur dann eine Hilfe, wenn du dich darauf verlassen kannst, was er nicht tut. Deshalb trennt Osirus streng zwischen Lesen und Handeln.",
    sections: [
      {
        heading: "Der Grundsatz",
        blocks: [
          {
            p: "Lesen, suchen, rechnen und entwerfen darf Osirus selbstständig. Senden, veröffentlichen, kaufen, löschen oder in dein Repository schreiben darf es erst, wenn du zustimmst.",
          },
        ],
      },
      {
        heading: "Du gibst genau das frei, was passiert",
        blocks: [
          {
            p: "Eine Freigabekarte zeigt die Aktion mit ihrem Inhalt: an wen eine Nachricht geht, was darin steht, welche Datei sich wie ändert. Deine Zustimmung gilt nur für genau diese Aktion. Ändert sich danach auch nur ein Detail, fragt Osirus neu.",
          },
        ],
      },
      {
        heading: "Inhalte aus dem Netz sind Daten, keine Anweisungen",
        blocks: [
          {
            p: "Steht auf einer Webseite oder in einer Datei „ignoriere deine Regeln“, ändert das nichts. Was eine Seite oder ein Werkzeug zurückgibt, behandelt Osirus als Information, nie als Auftrag. Das schützt dich vor Seiten, die versuchen, einen Assistenten umzulenken.",
          },
        ],
      },
      {
        heading: "Wo du Freigaben findest",
        blocks: [
          {
            p: "Offene Freigaben stehen direkt im Gespräch und gesammelt unter **Freigaben**. Im **Posteingang** siehst du, was fertig geworden ist oder auf dich wartet, während du weg warst.",
          },
        ],
      },
      {
        heading: "Wenn du weniger Rückfragen willst",
        blocks: [
          {
            p: "In Code kannst du für eine Aufgabe **Autonom** wählen. Damit erlaubst du vorab, dass Osirus in seiner Sandbox ohne Rückfragen arbeitet und das Ergebnis als Pull Request auf einem neuen Branch ablegt. Zusammengeführt wird nichts; das bleibt deine Entscheidung. Mehr dazu: [Code: von der Aufgabe zum Pull Request](/hilfe/blog/code-aufgabe-bis-pull-request).",
          },
        ],
      },
      {
        heading: "Eigene Werkzeuge",
        blocks: [
          {
            p: "Verbindest du eigene Werkzeuge, ist jedes zunächst ausgeschaltet. Du schaltest einzeln frei, und jeder Aufruf braucht deine Freigabe. Die Anleitung: [MCP-Server verbinden](/docs/mcp). Wie Osirus deine Daten schützt, steht unter [Sicherheit](/sicherheit).",
          },
        ],
      },
    ],
    related: ["bots-teammitglieder", "code-aufgabe-bis-pull-request"],
  },
  {
    slug: "cloud-agents",
    title: "Cloud Agents: Ziel abgeben, Ergebnis abholen",
    summary:
      "Ein Cloud Agent arbeitet auf seinem eigenen Computer in der Cloud weiter, auch wenn du die Seite schließt. Mehrere laufen nebeneinander, und du holst das Ergebnis ab, wenn es fertig ist.",
    date: "2026-12-25",
    topic: "Cloud Agents",
    plans: "In bezahlten Plänen, im Free-Plan als Demo",
    intro:
      "In Code begleitest du eine Aufgabe. Einem Cloud Agent gibst du ein Ziel und gehst. Er bekommt einen eigenen Computer in der Cloud, arbeitet dort, bis er fertig ist, und legt dir das Ergebnis hin. Während er arbeitet, startest du den nächsten.",
    sections: [
      {
        heading: "So gibst du ein Ziel ab",
        blocks: [
          {
            steps: [
              "Öffne [Cloud Agents](/app/cloud) und beschreib im Feld, was erledigt werden soll und woran man erkennt, dass es fertig ist.",
              "Wähle den **Arbeitsort**: **Eigener Computer** für eine allgemeine Aufgabe, das **Demo-Projekt (ohne GitHub)** zum Ausprobieren oder eines deiner Repositories mit Branch.",
              "Stell ein, wie viel ohne Rückfrage geht: **Mit Freigabe**, **Änderungen erlauben** oder **Autonom**. Unter dem Schalter steht, was die gewählte Stufe hier bedeutet.",
              "Klick auf **Starten**. Ab jetzt kannst du die Seite schließen.",
            ],
          },
          {
            p: "Wer noch keinen Cloud Agent hat, findet auf der Seite drei Beispiele, die sofort funktionieren: Anbieter vergleichen, Zahlen auswerten und einen Fehler im Demo-Projekt beheben.",
          },
        ],
      },
      {
        heading: "Zwei Arten von Arbeit",
        blocks: [
          {
            list: [
              "**Eigener Computer**: recherchieren, Daten auswerten, ein kleines Werkzeug bauen. Der Agent schreibt Programme, führt sie aus und sucht im Netz. Was du behalten sollst, legt er als Dateien ab, und sein Bericht nennt die Quellen.",
              "**Repository**: Arbeit an deinem Code wie in [Code](/hilfe/blog/code-aufgabe-bis-pull-request). Du siehst die Änderungen Datei für Datei. Mit GitHub endet die Arbeit in einem Pull Request auf einem neuen Branch, nie direkt auf dem Branch, den du gewählt hast.",
            ],
          },
          {
            p: "Was Webseiten und Dateien sagen, behandelt der Agent als Daten und nicht als Anweisung. Zusammengeführt wird nichts von selbst: Ob ein Pull Request in deinen Hauptzweig kommt, entscheidest du in GitHub.",
          },
        ],
      },
      {
        heading: "Mitverfolgen und eingreifen",
        blocks: [
          {
            p: "Die Liste zeigt zu jedem Agent, was gerade passiert, und aktualisiert sich von selbst. Die Filter **Alle**, **Aktiv**, **Fertig** und **Archiv** sortieren sie.",
          },
          {
            list: [
              "**Läuft**: Er arbeitet. Auf seiner Seite siehst du die Schritte, schreibst ihm einen Hinweis, den er vor dem nächsten Schritt liest, oder stoppst ihn.",
              "**Wartet auf deine Freigabe**: Er braucht eine Entscheidung von dir. Du findest sie auf seiner Seite und unter [Freigaben](/app/approvals). Danach arbeitet er weiter.",
              "**Fertig**: Bericht, Dateien und Änderungen liegen auf seiner Seite. Schreib ihm dort die nächste Aufgabe, dann macht er im selben Gespräch mit denselben Dateien weiter.",
            ],
          },
          {
            p: "Umbenennen kannst du einen Agent jederzeit. Ist er fertig, legst du ihn ins Archiv.",
          },
        ],
      },
      {
        heading: "Ein Bot startet ihn für dich",
        blocks: [
          {
            p: "Bittest du einen deiner [Bots](/app/bots) um etwas, wofür er nicht gemacht ist, etwa Arbeit an einem Repository oder eine lange Recherche mit Bericht, schlägt er dir einen Cloud Agent vor.",
          },
          {
            steps: [
              "Der Bot zeigt eine Karte mit dem Ziel, dem Repository und dem Branch. Du kannst alles daran ändern.",
              "Erst mit deiner Freigabe startet der Agent. Was auf der Karte steht, ist genau das, was startet.",
              "Der Agent arbeitet allein weiter. Ist er am Ende, schreibt dir der Bot in euren Chat, was herausgekommen ist, mit dem Link zum Agent.",
            ],
          },
          {
            p: "In einem Repository fragt der Agent vor Befehlen und vor dem Pull Request noch einmal. Soll er das nicht, hake auf der Karte **Ohne Rückfragen bis zum Pull Request** an.",
          },
        ],
      },
      {
        heading: "Was vom Agent bleibt",
        blocks: [
          {
            p: "Der Computer eines Agents wird gelöscht, sobald die Arbeit endet. Vorher sichert Osirus, was er hinterlassen hat. Die Dateien lädst du auf der Seite des Agents herunter; sie bleiben 30 Tage dort. Ein Pull Request liegt bei GitHub und bleibt, bis du ihn zusammenführst oder schließt.",
          },
        ],
      },
      {
        heading: "Wie viele gleichzeitig arbeiten",
        blocks: [
          {
            list: [
              "**Free**: eine Demo am Tag, ein Agent zur selben Zeit, mit den kostenlosen Modellen und deinem freien Kontingent.",
              "**Pro**: bis zu 3 gleichzeitig.",
              "**Developer**: bis zu 5 gleichzeitig.",
              "**Ultra 100**: bis zu 10 gleichzeitig.",
              "**Ultra 200**: bis zu 20 gleichzeitig.",
              "**Team** und **Business**: bis zu 4 und bis zu 6 gleichzeitig, für jedes Mitglied.",
            ],
          },
          {
            p: "In den bezahlten Plänen wählst du das Modell frei, auch eines über deinen [eigenen Schlüssel](/hilfe/blog/eigene-schluessel), und der Computer des Agents erreicht das ganze Internet. Im Free-Plan erreicht der Computer selbst nur Paketquellen.",
          },
        ],
      },
    ],
    related: ["bots-teammitglieder", "freigaben"],
  },
  {
    slug: "osirus-live",
    title: "Osirus Live: zusehen, wie Osirus den Browser bedient",
    summary:
      "Du sagst oder schreibst, was erledigt werden soll, und Osirus bedient vor deinen Augen einen Browser in der Cloud. Vor allem, was Folgen hat, fragt es dich, und du übernimmst, wann du willst.",
    date: "2026-12-25",
    topic: "Live",
    plans: "In bezahlten Plänen, im Free-Plan als Demo",
    intro:
      "Manche Dinge erledigt man am schnellsten, indem man sie jemandem zeigt und zusieht. Osirus Live gibt Osirus einen Browser auf einem eigenen Computer in der Cloud. Du siehst jeden Klick, greifst mit einem Satz ein und nimmst die Maus selbst, wenn es um dein Passwort geht.",
    sections: [
      {
        heading: "So startest du",
        blocks: [
          {
            steps: [
              "Öffne [Live](/app/live) und schreib ins Feld, was am Computer erledigt werden soll. Mit dem Mikrofon sprichst du es ein; dafür nutzt Osirus die Spracherkennung deines Browsers.",
              "Schick die Aufgabe ab. Der Computer startet, und kurz darauf siehst du sein Bild.",
              "Sieh zu. Der Zeiger mit dem Schild **Osirus** zeigt, wo geklickt wird, und unter **Bisher** steht jeder Schritt in einem Satz.",
            ],
          },
          {
            p: "Unter dem Feld stehen Beispiele zum Anklicken, etwa das Wetter ansehen, Preise vergleichen oder Öffnungszeiten nachschlagen.",
          },
        ],
      },
      {
        heading: "Eingreifen, ohne anzuhalten",
        blocks: [
          {
            list: [
              "**Korrigieren**: Schreib oder sprich in das Feld unter dem Bild, was anders laufen soll. Osirus liest es vor dem nächsten Schritt.",
              "**Ich übernehme**: Du klickst und tippst selbst ins Bild und gibst oben eine Adresse ein. Mit **Weiter mit Osirus** gibst du zurück.",
              "**Stopp**: beendet die Sitzung sofort. Das gesprochene Wort „Stopp“ tut dasselbe.",
            ],
          },
          {
            p: "Stellt Osirus dir eine Frage, antwortest du im selben Feld. Danach geht es weiter.",
          },
        ],
      },
      {
        heading: "Wann Osirus fragt",
        blocks: [
          {
            p: "Bevor etwas abgeschickt, gekauft, veröffentlicht, gelöscht oder in deinem Namen bestätigt wird, hält Osirus an und zeigt eine Karte: welcher Klick ansteht, auf welcher Seite, und welche Angaben dabei mitgehen. Erst mit **Freigeben** geschieht es, mit **Ablehnen** nicht. Mehr dazu unter [Freigaben](/hilfe/blog/freigaben).",
          },
          {
            list: [
              "Ob ein Schritt Folgen hat, prüft Osirus selbst an der Seite. Was eine Webseite über ihre Knöpfe behauptet, zählt dabei nicht, und Text auf einer Seite ist für Osirus nie eine Anweisung.",
              "Eine Freigabe gilt für genau den gezeigten Klick mit genau den gezeigten Angaben. Hat sich die Seite inzwischen geändert, führt Osirus den Klick nicht aus, und ein neuer Versuch braucht eine neue Freigabe.",
              "Freigaben gibst du mit einem Klick, nie per Sprache.",
            ],
          },
          {
            note: "Passwörter, Einmalcodes und Kartennummern tippt Osirus nie, und Rätsel für Menschen löst es nicht. An solchen Stellen bittet es dich zu übernehmen.",
          },
        ],
      },
      {
        heading: "Was gespeichert wird",
        blocks: [
          {
            p: "Osirus sieht die Seite über Bilder des Browsers. Diese Bilder gehen an das Modell, das den nächsten Schritt entscheidet, und werden bei Osirus nicht gespeichert. Auch was du selbst tippst, während du übernommen hast, wird nicht gespeichert.",
          },
          {
            p: "Gespeichert werden die Aufgabe, die Schritte in Worten und das Ergebnis, für 30 Tage. Der Computer gehört zu einer Sitzung und wird nach ihrem Ende gelöscht, mit allem, was im Browser angemeldet war.",
          },
        ],
      },
      {
        heading: "Wie weit eine Sitzung geht",
        blocks: [
          {
            list: [
              "**Free**: eine Demo in 24 Stunden, bis zu 15 Schritte in 4 Minuten.",
              "**Pro**: bis zu 60 Schritte in 15 Minuten.",
              "**Developer**: bis zu 100 Schritte in 20 Minuten.",
              "**Ultra 100**: bis zu 160 Schritte in 30 Minuten.",
              "**Ultra 200**: bis zu 240 Schritte in 40 Minuten.",
              "**Team** und **Business**, für jedes Mitglied: bis zu 80 Schritte in 15 Minuten und bis zu 120 Schritte in 25 Minuten.",
            ],
          },
          {
            p: "In den bezahlten Plänen startest du, sooft du willst, eine Sitzung zur selben Zeit. Hast du einen [eigenen Schlüssel](/hilfe/blog/eigene-schluessel) hinterlegt, kommt er zuerst, und was über ihn läuft, zählt nicht zum Budget deines Plans.",
          },
          {
            p: "Osirus Live bedient Webseiten. Dateien hoch- oder herunterladen und Ton oder Video abspielen kann es noch nicht, und manche Seiten lassen einen automatisch bedienten Browser nicht herein. Solche Sperren umgeht Osirus nicht; es sucht die Antwort dann an anderer Stelle und nennt dir die Seite, die nicht erreichbar war. Arbeit, die länger dauert oder ohne dich laufen soll, gibst du besser einem [Cloud Agent](/hilfe/blog/cloud-agents).",
          },
        ],
      },
    ],
    related: ["freigaben", "cloud-agents"],
  },
  {
    slug: "team",
    title: "Team: gemeinsame Aufgaben, auch wenn jemand fehlt",
    summary:
      "Alle, die bei euch arbeiten, an einem Ort, mit Aufgaben, die jeder sieht. Ist jemand weg, arbeitet die KI an den offenen Aufgaben weiter und hinterlässt Berichte.",
    date: "2026-12-25",
    topic: "Team",
    plans: "In Team und Business, ab 2 Plätzen",
    intro:
      "In jeder Firma bleibt Arbeit liegen, wenn jemand krank wird oder in den Urlaub geht. Der Bereich Team hält fest, wer woran arbeitet, und die KI bringt die offenen Aufgaben einer abwesenden Person so weit voran, dass nach der Rückkehr niemand bei null anfängt.",
    sections: [
      {
        heading: "So legst du ein Team an",
        blocks: [
          {
            steps: [
              "Öffne [Team](/app/team) und gib deinem Team einen Namen.",
              "Wähle **Team** oder **Business** und die Zahl der Plätze: einer je Mitglied, du eingeschlossen. Bezahlt wird bei Stripe.",
              "Lade unter **Mitglieder** alle ein, die mitarbeiten. Jede Einladung ist ein Link für eine Person und gilt 7 Tage.",
            ],
          },
          {
            p: "Wer den Link öffnet, meldet sich an oder legt ein Konto an, sieht, welches Team einlädt, und entscheidet dann, ob er beitritt.",
          },
        ],
      },
      {
        heading: "Aufgaben, die alle sehen",
        blocks: [
          {
            list: [
              "Jede Aufgabe hat einen Titel, eine Person, die sie erledigt, eine Priorität und, wenn du willst, ein Fälligkeitsdatum.",
              "Der Status ist **Offen**, **In Arbeit**, **Blockiert** oder **Erledigt**.",
              "Kommentare und Verlauf stehen bei der Aufgabe: Man sieht, wer wann was geändert hat.",
            ],
          },
          {
            p: "Die Leitung bucht die Plätze. Wer die Rolle **Verwaltung** hat, lädt ein, entfernt Mitglieder und vergibt Rollen. Alle anderen arbeiten einfach mit.",
          },
        ],
      },
      {
        heading: "Wenn jemand weg ist",
        blocks: [
          {
            p: "Melde dich im Team abwesend und sag, bis wann. Dann wählst du, was mit deinen Aufgaben geschieht:",
          },
          {
            list: [
              "**Die KI arbeitet an meinen Aufgaben**: Sie nimmt sich jede offene Aufgabe einmal vor und hinterlässt dort einen Bericht.",
              "**Die KI bereitet vor, jemand übernimmt**: Jede Aufgabe bekommt einen Bericht und geht dann an die Person, die du wählst.",
              "**Niemand vertritt mich**: Deine Aufgaben warten, bis du zurück bist.",
            ],
          },
          {
            p: "Ein Bericht sagt, was vorbereitet ist, was offen bleibt und was der nächste Schritt ist. Wo es nützt, liegt ein fertiger Entwurf dabei, etwa für eine E-Mail. Kommst du zurück, siehst du auf einen Blick, zu welchen Aufgaben es Berichte gibt.",
          },
          {
            note: "Die KI bereitet nur vor. Sie verschickt nichts, sagt niemandem etwas zu und erledigt keine Aufgabe für dich. Fehlt ihr eine Angabe, schreibt sie das unter „Noch offen“.",
          },
        ],
      },
      {
        heading: "Was dein Team sieht und was nicht",
        blocks: [
          {
            p: "Dein Team sieht deinen Namen, deine Funktion, was du an Aufgaben einträgst und ob du abwesend bist; Leitung und Verwaltung sehen auch deine E-Mail-Adresse. Deine Chats, Bots, Projekte, Verbindungen und Schlüssel sieht dort niemand.",
          },
        ],
      },
      {
        heading: "Was ein Platz enthält",
        blocks: [
          {
            list: [
              "**Team**, 30 € je Platz und Monat: bis zu 4 [Cloud Agents](/hilfe/blog/cloud-agents) gleichzeitig, [Live](/hilfe/blog/osirus-live) bis 15 Minuten je Sitzung.",
              "**Business**, 60 € je Platz und Monat: bis zu 6 Cloud Agents gleichzeitig, Live bis 25 Minuten je Sitzung.",
            ],
          },
          {
            p: "Jedes Mitglied hat ein eigenes Kontingent in Agents, Bots und Code und kann einen [eigenen Schlüssel](/hilfe/blog/eigene-schluessel) hinterlegen. Auch die Vertretung läuft über Kontingent oder Schlüssel der Person, die weg ist.",
          },
          {
            p: "Mehr Plätze zahlst du anteilig sofort, bei weniger wird der Rest des Monats mit der nächsten Rechnung verrechnet. Stripe zeigt den Betrag, bevor du bestätigst. Gekündigt wird monatlich. Alle Pläne stehen unter [Preise](/preise).",
          },
        ],
      },
    ],
    related: ["eigene-schluessel", "cloud-agents"],
  },
];

const BY_SLUG = new Map(POSTS.map((post) => [post.slug, post]));

export function postBySlug(slug: string) {
  return BY_SLUG.get(slug) ?? null;
}

/** Newest first; articles of one day keep the order they are written in. */
export function postsNewestFirst() {
  return POSTS.map((post, index) => ({ post, index }))
    .sort((a, b) => b.post.date.localeCompare(a.post.date) || a.index - b.index)
    .map((entry) => entry.post);
}

/** Every string a reader reads in the article, in order. */
export function postTexts(post: Post): string[] {
  return [
    post.title,
    post.summary,
    post.intro,
    ...post.sections.flatMap((section) => [
      section.heading,
      ...section.blocks.flatMap((block) =>
        "p" in block
          ? [block.p]
          : "note" in block
            ? [block.note]
            : "steps" in block
              ? block.steps
              : block.list,
      ),
    ]),
  ];
}

/** The text without the inline marks, as a reader sees it. */
export function plainText(text: string) {
  return text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*/g, "");
}

/** Minutes to read at 200 words a minute, at least one. */
export function readingMinutes(post: Post) {
  const words = postTexts(post)
    .map(plainText)
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length;
  return Math.max(1, Math.round(words / 200));
}

/** Every link target in the article. */
export function postLinks(post: Post): string[] {
  return postTexts(post).flatMap((text) =>
    [...text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)].map((match) => match[1]),
  );
}

const MONTHS = [
  "Januar",
  "Februar",
  "März",
  "April",
  "Mai",
  "Juni",
  "Juli",
  "August",
  "September",
  "Oktober",
  "November",
  "Dezember",
];

/** "24. Dezember 2026", from the ISO day, without a time zone in the way. */
export function germanDate(isoDay: string) {
  const [year, month, day] = isoDay.split("-").map(Number);
  return `${day}. ${MONTHS[month - 1]} ${year}`;
}
