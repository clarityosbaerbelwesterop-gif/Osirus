import type { Metadata } from "next";
import { MarkdownDoc } from "@/components/legal/markdown-doc";

export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Auftragsverarbeitungsvertrag (AVV) nach Art. 28 DSGVO",
  description:
    "Muster-AVV für Geschäftskunden von Osirus nach Art. 28 DSGVO, mit Unterauftragsverarbeitern und technischen und organisatorischen Maßnahmen.",
  alternates: { canonical: "/legal/avv" },
};

export default function AvvPage() {
  return (
    <article className="legal-body" lang="de">
      <p className="legal-actions">
        <a href="/legal/avv.pdf" download>
          Als PDF herunterladen
        </a>
      </p>
      <MarkdownDoc file="avv-vorlage.md" />
    </article>
  );
}
