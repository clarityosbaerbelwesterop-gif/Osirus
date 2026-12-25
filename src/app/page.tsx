import type { Metadata, Route } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import { ProductFrame } from "@/components/marketing/product-frame";
import { OsirusMark } from "@/components/shell/osirus-mark";
import { auth } from "@/lib/auth/server";
import { isFreeTierEnabled, startAccountLabel } from "./free-tier";
import { absoluteUrl } from "./site-url";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Osirus – Dein KI-Team mit Freigabeknopf",
  description:
    "Osirus von ClarityCompassAI ist dein KI-Team für Chat, Bots und Code. Antworten mit Quellen, das passende Modell wählt Osirus selbst, jede Aktion nach außen erst nach deiner Freigabe. Gespeichert in Frankfurt (EU).",
  alternates: { canonical: "/" },
};

// The product trailer: one real session on the live site, re-recorded on
// 7 Dec 2026 after the copy fixes (manual workflow product-trailer.yml).
// Set to false to take it off the page without deleting its files.
const SHOW_TRAILER = true;

/**
 * A trailer file under the version of its content (next.config.ts,
 * trailer-version.ts): a re-recorded trailer is a new URL, so no browser
 * plays a copy of the old one it kept. Without a version, the plain URL.
 */
function trailerFile(name: string) {
  const version = process.env.OSIRUS_TRAILER_VERSION;
  return version ? `/trailer/${name}?v=${version}` : `/trailer/${name}`;
}

export default async function HomePage() {
  const { data: session } = await auth
    .getSession()
    .catch(() => ({ data: null }));
  if (session?.user) redirect("/app");
  const startLabel = startAccountLabel();
  const freeTier = isFreeTierEnabled();

  const jsonLdSoftware = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "Osirus",
    applicationCategory: "BusinessApplication",
    operatingSystem: "Web",
    url: absoluteUrl("/"),
    description:
      "KI-Team für Chat, Bots und Code, mit Freigabe vor jeder Aktion nach außen.",
    publisher: { "@type": "Organization", name: "ClarityCompassAI" },
  };

  const jsonLdOrg = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": "https://osirus-ai.com/#organization",
        name: "ClarityCompassAI",
        url: "https://osirus-ai.com",
        logo: "https://osirus-ai.com/icon-512.png",
        brand: { "@type": "Brand", name: "Osirus" },
      },
      {
        "@type": "WebSite",
        "@id": "https://osirus-ai.com/#website",
        name: "Osirus",
        alternateName: ["Osirus AI", "ClarityCompassAI", "osirus-ai.com"],
        url: "https://osirus-ai.com/",
        inLanguage: "de",
        publisher: { "@id": "https://osirus-ai.com/#organization" },
      },
    ],
  };

  return (
    <main className="ln" lang="de">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLdSoftware) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLdOrg) }}
      />
      <a className="skip-link" href="#inhalt">
        Zum Inhalt
      </a>
      <header className="ln-wrap ln-header">
        <Link href="/" className="ln-brand">
          <OsirusMark />
          Osirus
        </Link>
        <nav className="ln-nav" aria-label="Hauptnavigation">
          <a className="ln-nav-section" href="#was">
            Produkt
          </a>
          <a className="ln-nav-section" href="#bots">
            Bots
          </a>
          <Link className="ln-nav-section" href="/sicherheit">
            Sicherheit
          </Link>
          {SHOW_TRAILER ? (
            <a className="ln-nav-section" href="#video">
              Video
            </a>
          ) : null}
          <Link className="ln-nav-login" href="/auth/sign-in">
            Anmelden
          </Link>
          <Link className="ln-pill ln-pill-light" href="/auth/sign-up">
            {startLabel}
          </Link>
        </nav>
      </header>

      <div id="inhalt">
        <section className="ln-wrap ln-hero" aria-labelledby="hero-title">
          <p className="ln-overline">Gespeichert in Frankfurt · EU</p>
          <h1 id="hero-title" className="ln-display">
            Dein KI-Team mit <span className="ln-accent">Freigabeknopf</span>.
          </h1>
          <div className="ln-hero-foot">
            <p className="ln-lede">
              Osirus antwortet mit Quellen, arbeitet mit deinen Bots und in
              deinen Repositories. Für jede Aufgabe wählt es das passende
              Modell; alles, was nach außen wirkt, wartet auf deine Freigabe.
              {freeTier
                ? " Zum Einstieg steht ein begrenztes kostenloses Kontingent bereit."
                : ""}
            </p>
            <div className="ln-actions">
              <Link
                className="ln-pill ln-pill-light ln-pill-lg"
                href="/auth/sign-up"
              >
                {startLabel}
              </Link>
              <Link
                className="ln-pill ln-pill-line ln-pill-lg"
                href="/auth/sign-in"
              >
                Anmelden
              </Link>
            </div>
          </div>
        </section>

        <section
          className="ln-wrap ln-frame-wrap"
          aria-label="So arbeitet Osirus"
        >
          <ProductFrame />
        </section>

        <section
          className="ln-wrap ln-index"
          id="was"
          aria-labelledby="was-title"
        >
          <h2 id="was-title" className="ln-overline">
            Was Osirus macht
          </h2>
          <ol className="ln-list">
            <li id="chat">
              <span className="ln-num" aria-hidden="true">
                01
              </span>
              <h3>Chat</h3>
              <p>
                Schreib einfach los. Für Kurzes nimmt Osirus ein schnelles
                Modell, für Schweres ein Top-Modell; PDFs, Tabellen und Code
                liest es mit, Antworten aus dem Web tragen nummerierte Quellen,
                und Python- oder JavaScript-Code aus einer Antwort läuft auf
                Knopfdruck in einer abgeschotteten Sandbox.
              </p>
            </li>
            <li id="bots">
              <span className="ln-num" aria-hidden="true">
                02
              </span>
              <h3>Bots</h3>
              <p>
                Dein Team aus Spezialisten. Jeder Bot hat eine Rolle, einen
                eigenen Raum und erinnert sich an eure Unterhaltungen; im
                Gruppenchat arbeiten mehrere zusammen.
              </p>
            </li>
            <li id="code">
              <span className="ln-num" aria-hidden="true">
                03
              </span>
              <h3>Code</h3>
              <p>
                Vom Auftrag zum Pull Request. Osirus liest dein Repository,
                ändert den Code, führt die Tests aus und öffnet einen Pull
                Request zur Prüfung.
              </p>
            </li>
            <li id="cloud-agents">
              <span className="ln-num" aria-hidden="true">
                04
              </span>
              <h3>Cloud Agents</h3>
              <p>
                Gib ein Ziel ab und schließ die Seite. Jeder Agent arbeitet auf
                seinem eigenen Computer in der Cloud weiter und legt dir
                Bericht, Dateien oder einen Pull Request hin.{" "}
                <Link href={"/hilfe/blog/cloud-agents" as Route}>
                  So&nbsp;geht&nbsp;es
                </Link>
              </p>
            </li>
            <li id="live">
              <span className="ln-num" aria-hidden="true">
                05
              </span>
              <h3>Live</h3>
              <p>
                Sag, was im Browser erledigt werden soll, und sieh dabei zu.
                Bevor etwas Folgen hat, fragt Osirus dich, und die Maus nimmst
                du, wann du willst.{" "}
                <Link href={"/hilfe/blog/osirus-live" as Route}>
                  So&nbsp;geht&nbsp;es
                </Link>
              </p>
            </li>
            <li id="team">
              <span className="ln-num" aria-hidden="true">
                06
              </span>
              <h3>Team</h3>
              <p>
                Der gemeinsame Arbeitsplatz für deine Firma. Ist jemand weg,
                arbeitet die KI an den offenen Aufgaben weiter und hinterlässt
                Berichte.{" "}
                <Link href={"/hilfe/blog/team" as Route}>
                  So&nbsp;geht&nbsp;es
                </Link>
              </p>
            </li>
          </ol>
        </section>

        <section
          className="ln-wrap ln-proof"
          id="pruefung"
          aria-labelledby="pruefung-title"
        >
          <h2 id="pruefung-title" className="ln-statement">
            Nichts verlässt Osirus ohne dein OK.
          </h2>
          <ol className="ln-steps">
            <li>
              <span className="ln-step">01 · Plan</span>
              <p>
                Osirus zerlegt die Aufgabe und wählt das Modell, das zu ihr
                passt.
              </p>
            </li>
            <li>
              <span className="ln-step">02 · Prüfung</span>
              <p>
                Deterministische Checks und ein vom Ausführer getrenntes
                Prüfermodell kontrollieren das Ergebnis.
              </p>
            </li>
            <li>
              <span className="ln-step">03 · Freigabe</span>
              <p>
                Jeder Schreibzugriff auf verbundene Systeme wartet auf deinen
                Klick.
              </p>
            </li>
          </ol>
          <p className="ln-facts">
            Gespeichert in Frankfurt · Jeder Workspace auf Datenbankebene
            getrennt · Anfragen gehen nur an das antwortende Modell ·{" "}
            <Link href="/sicherheit">Sicherheit im Detail</Link> ·{" "}
            <Link href={"/legal/unterauftragsverarbeiter" as Route}>
              Wer was verarbeitet
            </Link>
          </p>
        </section>

        {SHOW_TRAILER ? (
          <section
            className="ln-wrap ln-trailer"
            id="video"
            aria-labelledby="trailer-title"
          >
            <h2 id="trailer-title" className="ln-overline">
              So arbeitet Osirus
            </h2>
            <p className="ln-trailer-lede">
              Eine echte Sitzung, aufgenommen auf osirus-ai.com mit einem
              Test-Konto: anmelden, fragen, Bots, Code, Preise.
            </p>
            <video
              className="ln-video"
              controls
              muted
              playsInline
              preload="none"
              poster={trailerFile("osirus-trailer-poster.jpg")}
              aria-describedby="trailer-note"
            >
              <source
                src={trailerFile("osirus-trailer.webm")}
                type="video/webm"
              />
              <source
                src={trailerFile("osirus-trailer.mp4")}
                type="video/mp4"
              />
              <track
                kind="captions"
                src={trailerFile("osirus-trailer.de.vtt")}
                srcLang="de"
                label="Deutsch"
                default
              />
            </video>
            <p id="trailer-note" className="ln-facts">
              Ohne Ton, mit Untertiteln · Wartezeiten im Zeitraffer · Das
              Test-Konto wurde nach der Aufnahme gelöscht
            </p>
          </section>
        ) : null}

        <section className="ln-wrap ln-close" aria-labelledby="start-title">
          <h2 id="start-title" className="ln-statement">
            Fang mit einer
            <br />
            Frage an.
          </h2>
          <Link
            className="ln-pill ln-pill-light ln-pill-lg"
            href="/auth/sign-up"
          >
            {startLabel}
          </Link>
        </section>
      </div>

      <footer className="ln-wrap ln-footer">
        <span className="ln-footer-credit">
          Ein Produkt von ClarityCompassAI · Moers
        </span>
        <Link href={"/preise" as Route}>Preise</Link>
        <Link href={"/hilfe" as Route}>Hilfe</Link>
        <Link href={"/status" as Route}>Status</Link>
        <Link href={"/legal/unterauftragsverarbeiter" as Route}>
          Unterauftragsverarbeiter
        </Link>
        <Link href="/legal/impressum">Impressum</Link>
        <Link href="/legal/privacy">Datenschutz</Link>
        <Link href="/legal/terms">AGB</Link>
        <Link href="/legal/cookies">Cookies</Link>
        <Link href="/sicherheit">Sicherheit</Link>
        <Link href="/kuendigen">Verträge hier kündigen</Link>
      </footer>
    </main>
  );
}
