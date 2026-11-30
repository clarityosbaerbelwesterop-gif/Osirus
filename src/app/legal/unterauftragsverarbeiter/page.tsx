import type { Metadata, Route } from "next";
import Link from "next/link";
import {
  MODEL_MAKERS,
  MODEL_SUBPROCESSORS,
  STORAGE_SUBPROCESSORS,
  SUBPROCESSORS_UPDATED,
  type Subprocessor,
} from "@/lib/legal/subprocessors";
import { OPERATOR } from "../operator";

export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Unterauftragsverarbeiter und Datenfluss",
  description:
    "Wer für Osirus Daten verarbeitet, wo und auf welcher Grundlage: Speicherung in Frankfurt, Zahlung über Stripe, Modellanfragen an die genannten Modellanbieter.",
  alternates: { canonical: "/legal/unterauftragsverarbeiter" },
};

function Table({ rows }: { rows: readonly Subprocessor[] }) {
  return (
    <div className="legal-table" tabIndex={0} role="region" aria-label="Liste">
      <table>
        <thead>
          <tr>
            <th scope="col">Unternehmen</th>
            <th scope="col">Leistung</th>
            <th scope="col">Daten</th>
            <th scope="col">Ort</th>
            <th scope="col">Grundlage</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name}>
              <th scope="row">{row.name}</th>
              <td>{row.purpose}</td>
              <td>{row.data}</td>
              <td>{row.location}</td>
              <td>{row.safeguard}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function SubprocessorsPage() {
  return (
    <article className="legal-body" lang="de">
      <h1>Unterauftragsverarbeiter und Datenfluss</h1>
      <p>Stand: {SUBPROCESSORS_UPDATED}</p>
      <p className="legal-actions">
        <a href="/legal/unterauftragsverarbeiter.pdf" download>
          Als PDF herunterladen
        </a>
      </p>

      <h2>Kurz gesagt</h2>
      <ul>
        <li>
          <strong>Gespeichert wird in Frankfurt (EU):</strong> Konto, Chats,
          Bots, Dateien und Einstellungen liegen in der Datenbank in Frankfurt;
          die Anwendung läuft dort.
        </li>
        <li>
          <strong>Beantwortet wird beim Modellanbieter:</strong> Damit ein
          Modell antworten kann, geht der Inhalt einer Anfrage an den Dienst
          dieses Modells. Diese Dienste sitzen überwiegend außerhalb der EU,
          meist in den USA. Osirus speichert dort nichts; wie lange ein Dienst
          eine Anfrage aufbewahrt, regeln seine eigenen Bedingungen, bei manchen
          Modellherstellern bis zu 30 Tage zur Missbrauchsprüfung. Eine
          Vereinbarung über Null-Speicherung (Zero Data Retention) hat Osirus
          mit den Modellanbietern derzeit nicht.
        </li>
        <li>
          <strong>Kein Training mit deinen Inhalten durch Osirus.</strong> An
          OpenRouter geht jede Anfrage mit der Vorgabe, nur Anbieter zu nutzen,
          die Eingaben weder speichern noch zum Training verwenden.
        </li>
        <li>
          <strong>Zahlung über Stripe:</strong> Kartendaten sieht nur Stripe,
          nie Osirus.
        </li>
      </ul>

      <h2>Speicherung, Betrieb und Zahlung</h2>
      <Table rows={STORAGE_SUBPROCESSORS} />

      <h2>Modellanbieter</h2>
      <p>
        Welcher Dienst eine Anfrage erhält, hängt vom Modell ab, das sie
        beantwortet: In Agents und bei Bots wählt Osirus es nach Aufgabe und
        Plan, in Code wählst du es selbst. Weitergeleitete Modelle stammen von
        Herstellern wie {MODEL_MAKERS}.
      </p>
      <Table rows={MODEL_SUBPROCESSORS} />

      <h2>Von dir verbundene Dienste</h2>
      <p>
        Dienste, die du selbst verbindest (GitHub, Vercel, Neon, Supabase,
        eigene MCP-Server), und Suchdienste bei eingeschalteter Websuche
        erhalten Daten nur im Einzelfall auf deine Anweisung; sie sind dafür
        selbst verantwortlich. Einzelheiten nennt die{" "}
        <Link href="/legal/privacy">Datenschutzerklärung</Link> in den
        Abschnitten 9, 18 und 19.
      </p>

      <h2>Änderungen</h2>
      <p>
        Geschäftskunden mit{" "}
        <Link href={"/legal/avv" as Route}>Auftragsverarbeitungsvertrag</Link>{" "}
        informieren wir mindestens 30 Tage vor einer Änderung dieser Liste per
        E-Mail. Fragen an{" "}
        <a href={`mailto:${OPERATOR.email}?subject=Unterauftragsverarbeiter`}>
          {OPERATOR.email}
        </a>
        .
      </p>
    </article>
  );
}
