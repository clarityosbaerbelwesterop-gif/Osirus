"use client";

import Link from "next/link";
import { keepInvitation } from "@/lib/teams/invite-cookie";

/** The two ways on for someone who is not signed in. */
export function InvitationWays({ code }: { code: string }) {
  const keep = () => keepInvitation(code);
  return (
    <div className="stack">
      <Link
        className="btn btn-primary btn-block"
        href="/auth/sign-in"
        onClick={keep}
      >
        Anmelden
      </Link>
      <Link
        className="btn btn-secondary btn-block"
        href="/auth/sign-up"
        onClick={keep}
      >
        Konto erstellen
      </Link>
      <p className="auth-footer">
        Damit du die Einladung danach wiederfindest, merkt sich dein Browser
        ihren Code bis zu einer Stunde.
      </p>
    </div>
  );
}
