import Link from "next/link";
import { redirect } from "next/navigation";
import { OsirusMark } from "@/components/shell/osirus-mark";
import { ensureOsirusUser } from "@/lib/auth/bootstrap";
import { consentIsCurrent, legalAcceptances } from "@/lib/legal/store";
import { LEGAL_VERSIONS, staleLegalDocuments } from "@/lib/legal/versions";
import { loadAuthUser } from "@/lib/product/session";
import { carry, wayOn } from "@/lib/product/way-on";
import { ConsentForm } from "./consent-form";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Zustimmung",
  robots: { index: false, follow: false },
};

export default async function ConsentPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const way = wayOn(await searchParams);
  const authUser = await loadAuthUser();
  if (!authUser) redirect("/auth/sign-in");
  await ensureOsirusUser(authUser);
  if (await consentIsCurrent(authUser.id)) redirect(carry("/app", way));
  const missing = staleLegalDocuments(await legalAcceptances(authUser.id));
  const onlyAge = missing.length === 1 && missing[0] === "age";
  return (
    <main className="auth-page">
      <section className="auth-card">
        <p className="auth-brand">
          <OsirusMark size={24} />
          Osirus
        </p>
        <h1>{onlyAge ? "Altersbestätigung" : "Zustimmung"}</h1>
        <p className="auth-lede">
          {onlyAge
            ? "Osirus ist ab 18 Jahren. Bitte gib einmal dein Geburtsdatum an; gespeichert wird nur, dass du volljährig bist."
            : "Bevor du Osirus nutzt, bestätigst du die aktuellen Texte. Jedes Häkchen gilt nur für die genannte Fassung und ist nicht vorausgewählt."}
        </p>
        <ConsentForm
          versions={LEGAL_VERSIONS}
          missing={missing}
          way={way?.query}
        />
        <p className="auth-footer">
          <Link href="/legal/terms">AGB</Link>
          {" · "}
          <Link href="/legal/privacy">Datenschutz</Link>
        </p>
      </section>
    </main>
  );
}
