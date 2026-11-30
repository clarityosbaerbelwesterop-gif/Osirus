import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";

export default function LegalLayout({ children }: { children: ReactNode }) {
  return (
    <main className="legal">
      <nav className="legal-nav" aria-label="Rechtliches">
        <Link className="legal-home" href="/">
          ← Osirus
        </Link>
      </nav>
      {children}
      <footer className="legal-footer">
        <Link href={"/preise" as Route}>Preise</Link>
        <Link href={"/hilfe" as Route}>Hilfe</Link>
        <Link href={"/status" as Route}>Status</Link>
        <Link href="/sicherheit">Sicherheit</Link>
        <Link href={"/legal/unterauftragsverarbeiter" as Route}>
          Unterauftragsverarbeiter
        </Link>
        <Link href={"/legal/toms" as Route}>TOM</Link>
        <Link href={"/legal/avv" as Route}>AVV</Link>
        <Link href="/legal/impressum">Impressum</Link>
        <Link href="/legal/privacy">Datenschutz</Link>
        <Link href="/legal/terms">AGB</Link>
        <Link href="/legal/eula">EULA</Link>
        <Link href="/legal/cookies">Cookies</Link>
        <Link href="/kuendigen">Verträge hier kündigen</Link>
      </footer>
    </main>
  );
}
