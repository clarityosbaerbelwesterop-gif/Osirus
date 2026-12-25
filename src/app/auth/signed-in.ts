import "server-only";
import { auth, authConfigured } from "@/lib/auth/server";

/** Whether this person has a session: then there is nothing to sign in to. */
export async function signedIn() {
  if (!authConfigured) return false;
  try {
    const { data } = await auth.getSession();
    return Boolean(data?.user);
  } catch {
    return false;
  }
}
