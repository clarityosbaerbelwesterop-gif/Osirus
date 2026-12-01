import type { Metadata, Route } from "next";
import Link from "next/link";

const CLAUDE_CODE_LINE =
  'claude mcp add --transport http osirus https://osirus-ai.com/api/mcp-server --header "Authorization: Bearer osk_…"';

export const metadata: Metadata = {
  title: "MCP-Server verbinden",
  description:
    "Eigene Werkzeuge über das Model Context Protocol (MCP) mit Osirus verbinden: Adresse und Schlüssel, Prüfung jedes Werkzeugs, Freigabe jedes Aufrufs.",
  alternates: { canonical: "/docs/mcp" },
};

export default function McpDocsPage() {
  return (
    <article className="legal-body docs" lang="de">
      <h1>MCP-Server verbinden</h1>
      <p className="security-lede">
        Über das Model Context Protocol (MCP) gibst du Osirus eigene Werkzeuge:
        dein Ticketsystem, deine Datenbank, interne Dienste. Osirus ruft sie nur
        auf, wenn du den Aufruf freigibst.
      </p>

      <h2>So verbindest du einen Server</h2>
      <ol className="docs-steps">
        <li>
          Öffne <strong>Verbindungen</strong> im Arbeitsbereich und wähle{" "}
          <strong>MCP-Server hinzufügen</strong>. Du kannst auch im offiziellen
          MCP Registry suchen; angeboten werden Server mit HTTP-Anbindung
          (Streamable HTTP).
        </li>
        <li>
          Trage die <strong>HTTPS-Adresse</strong> des Servers ein und, falls er
          einen verlangt, den <strong>Zugangsschlüssel</strong>. Schlüssel und
          Adressen mit Schlüssel speichert Osirus verschlüsselt (AES-256-GCM);
          angezeigt wird nur eine maskierte Adresse.
        </li>
        <li>
          Osirus meldet sich beim Server an und listet seine Werkzeuge. Jedes
          Werkzeug ist zunächst <strong>aus</strong>: Du liest Beschreibung und
          Eingaben und schaltest einzeln frei, was Osirus nutzen darf.
        </li>
        <li>
          Fertig: <strong>Code</strong>, <strong>Automationen</strong> und deine{" "}
          <strong>Bots</strong> können freigeschaltete Werkzeuge vorschlagen.
        </li>
      </ol>

      <h2>Was dich schützt</h2>
      <ul>
        <li>
          <strong>Freigabe jedes Aufrufs:</strong> Jeder Aufruf eines
          MCP-Werkzeugs wartet auf deine Freigabe genau dieser Eingabe. Die
          Freigabekarte zeigt alle Angaben, nichts wird still gekürzt.
        </li>
        <li>
          <strong>Keine stille Änderung:</strong> Ändert ein Server die
          Beschreibung oder die Eingaben eines Werkzeugs, nachdem du es geprüft
          hast, schaltet Osirus es ab, bis du es erneut prüfst. Geprüft wird bei
          jeder Statusabfrage und vor jedem Aufruf.
        </li>
        <li>
          <strong>Ergebnisse sind Daten:</strong> Was ein Werkzeug zurückgibt,
          behandelt Osirus als Inhalt, nie als Anweisung.
        </li>
        <li>
          <strong>Kein Zugriff auf interne Netze:</strong> Osirus ruft nur
          öffentlich erreichbare Adressen auf und prüft jede Weiterleitung.
        </li>
      </ul>

      <h2>Status und Fehler</h2>
      <p>
        Unter Verbindungen siehst du je Server, ob er erreichbar ist, wann er
        zuletzt geprüft wurde und wie schnell er antwortete. Antwortet ein
        Server nicht, schlagen nur seine Werkzeuge fehl; alles andere arbeitet
        weiter.
      </p>

      <h2 id="osirus-als-server">Osirus als MCP-Server</h2>
      <p>
        Umgekehrt geht es auch: Claude Code, Cursor und andere MCP-Clients
        können Osirus nutzen. Erstelle unter{" "}
        <Link href={"/app/settings/mcp" as Route}>
          Einstellungen → KI-Tools (MCP)
        </Link>{" "}
        ein Zugangstoken und verbinde den Client mit{" "}
        <code>https://osirus-ai.com/api/mcp-server</code>:
      </p>
      {/* Scrolls sideways on a phone, so it takes keyboard focus. */}
      <pre tabIndex={0} aria-label="Befehl für Claude Code">
        <code>{CLAUDE_CODE_LINE}</code>
      </pre>
      <ul>
        <li>
          <strong>ask_osirus</strong>: eine Frage an Osirus (Agents); Osirus
          wählt das Modell selbst.
        </li>
        <li>
          <strong>list_bots</strong> und <strong>ask_bot</strong>: deine Bots
          und eine Frage an einen von ihnen, in seiner Rolle.
        </li>
        <li>
          <strong>list_approvals</strong>: was auf deine Freigabe wartet.
          Entschieden wird nur in Osirus selbst, nie über den Server, damit kein
          Agent seine eigene Aktion freigeben kann.
        </li>
        <li>
          <strong>get_quota</strong>: wie viel deines Kontingents frei ist.
        </li>
      </ul>
      <p>
        Ein Token handelt in deinem Namen in einem Arbeitsbereich; Fragen zählen
        gegen dein Kontingent. Osirus speichert nur einen Hash des Tokens. Du
        kannst jedes Token jederzeit widerrufen; es wirkt dann sofort nicht
        mehr.
      </p>

      <h2>Datenschutz</h2>
      <p>
        Ein Server erhält die Eingaben der Aufrufe, die du freigibst; für ihn
        gelten die Bedingungen seines Betreibers. Mehr in der{" "}
        <Link href="/legal/privacy">Datenschutzerklärung</Link>, Abschnitt 9.
      </p>
    </article>
  );
}
