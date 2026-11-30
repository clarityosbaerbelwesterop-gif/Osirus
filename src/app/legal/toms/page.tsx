import type { Metadata } from "next";
import { MarkdownDoc } from "@/components/legal/markdown-doc";

export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Technische und organisatorische Maßnahmen (TOM)",
  description:
    "Die technischen und organisatorischen Maßnahmen von Osirus nach Art. 32 DSGVO: Verschlüsselung, Mandantentrennung, Freigaben, Verfügbarkeit, Prüfung.",
  alternates: { canonical: "/legal/toms" },
};

export default function TomPage() {
  return (
    <article className="legal-body" lang="de">
      <p className="legal-actions">
        <a href="/legal/toms.pdf" download>
          Als PDF herunterladen
        </a>
      </p>
      <MarkdownDoc file="tom.md" />
    </article>
  );
}
