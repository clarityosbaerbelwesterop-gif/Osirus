import { Download } from "lucide-react";

const FILES = [
  { list: "customers", label: "Kunden und Kontakte" },
  { list: "deals", label: "Vorgänge" },
  { list: "history", label: "Verlauf" },
] as const;

/** What the team has about its customers, for a spreadsheet or another program. */
export const FileExport = () => (
  <section className="card settings-group" aria-labelledby="export-heading">
    <h3 id="export-heading" className="team-subheading">
      Kunden als Datei laden
    </h3>
    <p className="subtle">
      Als CSV für Excel und andere Programme. Darin stehen Daten echter
      Menschen: Heb die Dateien nur auf, solange du sie brauchst.
    </p>
    <div className="row row-wrap">
      {FILES.map(({ list, label }) => (
        <a
          key={list}
          className="btn btn-secondary btn-sm"
          href={`/api/teams/customers/export?list=${list}`}
          download
        >
          <Download size={14} aria-hidden="true" /> {label}
        </a>
      ))}
    </div>
  </section>
);
