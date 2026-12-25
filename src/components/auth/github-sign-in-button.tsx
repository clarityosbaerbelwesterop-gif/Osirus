"use client";

import { authClient } from "@/lib/auth/client";
import { useState } from "react";
import { GithubMark } from "./github-mark";

/**
 * Starts Neon Auth's server-managed OAuth flow. The provider owns PKCE/state,
 * while this component keeps the return location fixed inside Osirus.
 */
export function GitHubSignInButton({
  disabled = false,
  beforeStart,
  way,
}: {
  disabled?: boolean;
  /** Return an error string to stop the redirect. Used by registration. */
  beforeStart?: () => Promise<string | null>;
  /** What the person came for ("plan=pro"), read again by /app. */
  way?: string;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signInWithGitHub() {
    if (disabled) return;
    setPending(true);
    setError(null);

    try {
      if (beforeStart) {
        const blocked = await beforeStart();
        if (blocked) {
          setError(blocked);
          setPending(false);
          return;
        }
      }
      const result = await authClient.signIn.social({
        provider: "github",
        callbackURL: way ? `/app?${way}` : "/app",
        // A failed round trip comes back here with ?error=<code>, which the
        // sign-in page explains, instead of stranding the person elsewhere.
        errorCallbackURL: "/auth/sign-in",
      });
      if (result.error) {
        setError(
          "Die Anmeldung mit GitHub konnte nicht starten. Bitte erneut versuchen.",
        );
        setPending(false);
      }
    } catch {
      setError(
        "Die Anmeldung mit GitHub konnte nicht starten. Bitte erneut versuchen.",
      );
      setPending(false);
    }
  }

  return (
    <div className="social-auth">
      <div className="auth-divider" aria-hidden="true">
        <span />
        oder
        <span />
      </div>
      <button
        className="social-auth-button"
        type="button"
        disabled={disabled || pending}
        onClick={signInWithGitHub}
      >
        <GithubMark />
        {pending ? "Weiter zu GitHub…" : "Weiter mit GitHub"}
      </button>
      {error ? (
        <p aria-live="polite" className="form-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
