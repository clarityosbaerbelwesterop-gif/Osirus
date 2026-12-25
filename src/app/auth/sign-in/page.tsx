import { redirect } from "next/navigation";
import { oauthErrorMessage } from "@/lib/auth/oauth-errors";
import { carry, wayOn } from "@/lib/product/way-on";
import { signedIn } from "../signed-in";
import { SignInForm } from "./sign-in-form";

type SignInPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** A plausible address from ?email=, else nothing. */
function prefilledEmail(value: string | string[] | undefined) {
  const email = typeof value === "string" ? value.trim() : "";
  return email.length <= 320 && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
}

export default async function SignInPage({ searchParams }: SignInPageProps) {
  const params = await searchParams;
  const oauthError = oauthErrorMessage(params.error);
  const way = wayOn(params);
  // Someone who is already signed in goes straight on.
  if (!oauthError && (await signedIn())) redirect(carry("/app", way));
  return (
    <SignInForm
      oauthError={oauthError}
      email={prefilledEmail(params.email)}
      way={way?.query}
      notice={
        params.reset === "1"
          ? "Passwort gespeichert. Bitte mit dem neuen Passwort anmelden."
          : null
      }
    />
  );
}
