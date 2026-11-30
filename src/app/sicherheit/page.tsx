import type { Metadata, Route } from "next";
import Link from "next/link";
import { OPERATOR } from "../legal/operator";

export const metadata: Metadata = {
  title: "Sicherheit und Datenschutz",
  description:
    "Wie Osirus deine Daten schützt: Speicherung in Frankfurt (EU), getrennte Workspaces, verschlüsselte Zugangsdaten, Freigabe vor jeder Aktion nach außen, transparente Modellanbieter und AVV für Unternehmen.",
  alternates: { canonical: "/sicherheit" },
};

const POINTS: Array<{ title: string; body: string }> = [
  {
    title: "Gespeichert in der EU",
    body: "Anwendung und Datenbank laufen in Rechenzentren in Frankfurt am Main. Deine Chats, Dateien und Einstellungen werden dort gespeichert, verschlüsselt im Ruhezustand und nur verschlüsselt (TLS) übertragen.",
  },
  {
    title: "Ehrlich zu den Modellen",
    body: "Damit ein Modell antworten kann, geht der Inhalt einer Anfrage an den Dienst dieses Modells, meist in den USA. Welche Dienste das sind, wo sie sitzen und auf welcher Grundlage, steht vollständig in der Liste der Unterauftragsverarbeiter.",
  },
  {
    title: "Getrennte Workspaces",
    body: "Jede Abfrage an die Datenbank läuft mit der Identität der angemeldeten Person. Die Datenbank selbst erzwingt, dass niemand Daten eines anderen Workspaces lesen oder ändern kann (Row Level Security), auch nicht durch einen Fehler in der Anwendung.",
  },
  {
    title: "Verschlüsselte Zugangsdaten",
    body: "Tokens für verbundene Dienste wie GitHub oder eigene MCP-Server werden mit AES-256-GCM verschlüsselt gespeichert und nur im Moment der Nutzung entschlüsselt. Sie erscheinen nie im Browser oder in Protokollen.",
  },
  {
    title: "Freigabe vor jeder Aktion nach außen",
    body: "Code und Automationen lesen selbstständig, aber alles, was in verbundenen Systemen etwas verändert, wartet auf deine ausdrückliche Freigabe. Jede Aktion wird mit Zeitpunkt protokolliert.",
  },
  {
    title: "Deine Inhalte bleiben deine",
    body: "Osirus nutzt deine Chats und Dateien nicht, um eigene Modelle zu trainieren. Inhalte werden nur verarbeitet, um deine Anfrage zu beantworten. Anweisungen in Dateien oder Webseiten behandelt Osirus als Inhalt, nicht als Befehl.",
  },
  {
    title: "Anmeldung und Zahlung",
    body: "Passwörter werden nur als sicherer Hash gespeichert, Anmeldeversuche sind begrenzt, Sitzungen liegen in geschützten Cookies. Kartendaten verarbeitet ausschließlich unser zertifizierter Zahlungsdienstleister; Osirus speichert keine Zahlungsdaten.",
  },
];

export default function SecurityPage() {
  return (
    <article className="legal-body security" lang="de">
      <h1>Sicherheit und Datenschutz</h1>
      <p className="security-lede">
        Osirus ist für Arbeit gebaut, bei der Fehler etwas kosten. Darum gilt:
        Deine Daten werden in der EU gespeichert, Workspaces sind auf
        Datenbankebene getrennt, und nichts wirkt nach außen ohne deine
        Freigabe.
      </p>

      <ul className="security-points">
        {POINTS.map((point) => (
          <li key={point.title}>
            <h2>{point.title}</h2>
            <p>{point.body}</p>
          </li>
        ))}
      </ul>

      <h2>Für Unternehmen: AVV nach Art. 28 DSGVO</h2>
      <p>
        Öffentlich und als PDF: der{" "}
        <Link href={"/legal/avv" as Route}>
          Auftragsverarbeitungsvertrag (Muster)
        </Link>
        , die{" "}
        <Link href={"/legal/toms" as Route}>
          technischen und organisatorischen Maßnahmen
        </Link>{" "}
        und die{" "}
        <Link href={"/legal/unterauftragsverarbeiter" as Route}>
          Unterauftragsverarbeiter
        </Link>
        . Den AVV schließen wir mit dir ab; schreib uns an{" "}
        <a href={`mailto:${OPERATOR.email}?subject=AVV%20f%C3%BCr%20Osirus`}>
          {OPERATOR.email}
        </a>
        .
      </p>

      <h2>Auskunft, Export und Löschung</h2>
      <p>
        Du kannst jederzeit Auskunft über deine Daten, eine Kopie oder die
        Löschung deines Kontos verlangen; formlos per E-Mail an die Adresse
        oben. Details stehen in der{" "}
        <Link href="/legal/privacy">Datenschutzerklärung</Link>.
      </p>

      <h2>Sicherheitslücke gefunden?</h2>
      <p>
        Melde sie bitte vertraulich an{" "}
        <a
          href={`mailto:${OPERATOR.email}?subject=Sicherheitsmeldung%20Osirus`}
        >
          {OPERATOR.email}
        </a>
        . Wir bestätigen den Eingang innerhalb von zwei Werktagen und halten
        dich über die Behebung auf dem Laufenden.
      </p>
    </article>
  );
}
