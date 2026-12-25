"use client";

import type { Route } from "next";
import Link from "next/link";
import { useState } from "react";
import { useActionState } from "react";
import { GitHubSignInButton } from "@/components/auth/github-sign-in-button";
import { OsirusMark } from "@/components/shell/osirus-mark";
import { latestAdultBirthDate } from "@/lib/legal/age";
import { assertSignupLegal, signUpWithEmail } from "./actions";

export function SignUpForm({
  way,
  note,
}: {
  /** What the person came for, as it stands in the address. */
  way?: string;
  /** The same in a sentence. */
  note?: string | null;
}) {
  const [state, action, pending] = useActionState(signUpWithEmail, null);
  const [terms, setTerms] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const accepted = terms && privacy;

  return (
    <main className="auth-page">
      <form action={action} className="auth-card">
        <p className="auth-brand">
          <OsirusMark size={24} />
          Osirus
        </p>
        <h1>Konto erstellen</h1>
        <p className="auth-lede">
          Dein persönlicher Workspace ist nach der ersten Anmeldung bereit.
        </p>
        {note ? <p className="form-notice">{note}</p> : null}
        {way ? <input type="hidden" name="way" value={way} /> : null}
        <label>
          Name
          <input
            name="name"
            type="text"
            autoComplete="name"
            defaultValue={state?.values?.name}
            required
          />
        </label>
        <label>
          E-Mail
          <input
            name="email"
            type="email"
            autoComplete="email"
            defaultValue={state?.values?.email}
            required
          />
        </label>
        <label>
          Passwort (mind. 8 Zeichen)
          <input
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={8}
            required
          />
        </label>
        <label>
          Geburtsdatum
          <input
            name="birthDate"
            type="date"
            autoComplete="bday"
            min="1900-01-01"
            max={latestAdultBirthDate()}
            aria-describedby="birth-date-hint"
            // The latest allowed date is today's in Germany; around midnight
            // the server's and the browser's day can differ.
            suppressHydrationWarning
            required
          />
          <span id="birth-date-hint" className="subtle">
            Osirus ist ab 18 Jahren. Gespeichert wird nur, dass du volljährig
            bist, nicht das Datum.
          </span>
        </label>
        <div className="auth-check">
          <input
            id="accept-terms"
            name="acceptTerms"
            type="checkbox"
            checked={terms}
            onChange={(event) => setTerms(event.target.checked)}
          />
          <label htmlFor="accept-terms">
            Ich akzeptiere die <Link href="/legal/terms">AGB</Link>
          </label>
        </div>
        <div className="auth-check">
          <input
            id="accept-privacy"
            name="acceptPrivacy"
            type="checkbox"
            checked={privacy}
            onChange={(event) => setPrivacy(event.target.checked)}
          />
          <label htmlFor="accept-privacy">
            Ich habe die <Link href="/legal/privacy">Datenschutzerklärung</Link>{" "}
            gelesen
          </label>
        </div>
        {state?.error ? (
          <div className="form-error" role="alert">
            <p>{state.error}</p>
            {state.exists ? (
              <p className="form-error-actions">
                <Link
                  href={
                    `/auth/sign-in?email=${encodeURIComponent(state.values?.email ?? "")}${way ? `&${way}` : ""}` as Route
                  }
                >
                  Zur Anmeldung
                </Link>
                <Link
                  href={
                    `/auth/forgot-password?email=${encodeURIComponent(state.values?.email ?? "")}` as Route
                  }
                >
                  Passwort zurücksetzen
                </Link>
              </p>
            ) : null}
          </div>
        ) : null}
        <button
          type="submit"
          className="btn btn-primary auth-submit"
          disabled={pending || !accepted}
        >
          {pending ? "Wird erstellt…" : "Konto erstellen"}
        </button>
        <GitHubSignInButton
          way={way}
          disabled={!accepted}
          beforeStart={async () => {
            const gate = await assertSignupLegal({ terms, privacy });
            return gate?.error ?? null;
          }}
        />
        <p className="auth-footer">
          Schon registriert?{" "}
          <Link href={`/auth/sign-in${way ? `?${way}` : ""}` as Route}>
            Anmelden
          </Link>
        </p>
      </form>
    </main>
  );
}
