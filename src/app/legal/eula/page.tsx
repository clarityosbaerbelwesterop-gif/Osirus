import type { Route } from "next";
import { permanentRedirect } from "next/navigation";

// The end-user licence (EULA) became part of the AGB on 2026-11-30 (§ 9,
// "Nutzungsrechte, Inhalte und Ergebnisse"): one contract text, as usual for
// a German SaaS. Old links land on that section.
export default function EulaPage() {
  permanentRedirect("/legal/terms#nutzungsrechte" as Route);
}
