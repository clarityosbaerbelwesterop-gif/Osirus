import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { OsirusMark } from "@/components/shell/osirus-mark";
import { InvitationWays } from "@/components/team/invitation-ways";
import { loadAuthUser } from "@/lib/product/session";
import { readInvitationCode } from "@/lib/teams/invite-code";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Einladung in ein Team",
  // For the person who got the link, not for search.
  robots: { index: false, follow: false },
};

/**
 * Where an invitation's link lands. Signed in: straight to the invitation.
 * Otherwise this page says what is going on and leads through sign-in; which
 * team it is about is shown only to a signed-in person.
 */
export default async function InvitationPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const code = readInvitationCode((await params).code);
  const signedIn = await loadAuthUser().catch(() => null);
  if (signedIn)
    redirect(`/app/team?code=${encodeURIComponent(code ?? "")}` as Route);
  return (
    <main className="auth-page">
      <section className="auth-card">
        <p className="auth-brand">
          <OsirusMark size={24} />
          Osirus
        </p>
        <h1>Du bist in ein Team eingeladen</h1>
        {code ? (
          <>
            <p className="auth-lede">
              Melde dich an oder leg dir ein Konto an. Danach zeigen wir dir,
              welches Team dich einlädt, und du entscheidest, ob du beitrittst.
            </p>
            <InvitationWays code={code} />
          </>
        ) : (
          <p className="auth-lede">
            Dieser Link ist nicht vollständig. Kopiere ihn noch einmal ganz,
            oder lass dir einen neuen schicken.
          </p>
        )}
      </section>
    </main>
  );
}
