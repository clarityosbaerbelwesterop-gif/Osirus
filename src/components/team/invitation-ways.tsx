import type { Route } from "next";
import Link from "next/link";

/** The two ways on for someone who is not signed in; both lead back here. */
export function InvitationWays({ code }: { code: string }) {
  return (
    <div className="stack">
      <Link
        className="btn btn-primary btn-block"
        href={`/auth/sign-in?einladung=${code}` as Route}
      >
        Anmelden
      </Link>
      <Link
        className="btn btn-secondary btn-block"
        href={`/auth/sign-up?einladung=${code}` as Route}
      >
        Konto erstellen
      </Link>
    </div>
  );
}
