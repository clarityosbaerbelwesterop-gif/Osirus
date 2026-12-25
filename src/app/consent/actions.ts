"use server";

import { redirect } from "next/navigation";
import { ensureOsirusUser } from "@/lib/auth/bootstrap";
import { ageError } from "@/lib/legal/age";
import { legalAcceptances, recordCurrentConsent } from "@/lib/legal/store";
import { staleLegalDocuments } from "@/lib/legal/versions";
import { loadAuthUser } from "@/lib/product/session";
import { carry, wayOn } from "@/lib/product/way-on";

export type ConsentState = { error: string } | null;

/**
 * Confirms what the consent page asked for: every text that is missing or
 * older than its current version (each one checked on its own) and, once,
 * the age (18 or over, from the date of birth, which is not stored).
 */
export async function acceptLegalDocuments(
  _previous: ConsentState,
  formData: FormData,
): Promise<ConsentState> {
  const way = new URLSearchParams(String(formData.get("way") ?? ""));
  const next = carry("/app", wayOn(way));
  const authUser = await loadAuthUser();
  if (!authUser) redirect("/auth/sign-in");
  await ensureOsirusUser(authUser);
  const missing = staleLegalDocuments(await legalAcceptances(authUser.id));
  if (!missing.length) redirect(next);
  const texts = missing.filter((document) => document !== "age");
  if (texts.some((document) => formData.get(document) !== "on")) {
    return {
      error:
        texts.length > 1
          ? "Bitte bestätige jeden Text einzeln."
          : "Bitte bestätige den Text.",
    };
  }
  if (missing.includes("age")) {
    const tooYoung = ageError(formData.get("birthDate"));
    if (tooYoung) return { error: tooYoung };
  }
  await recordCurrentConsent(authUser.id, missing);
  redirect(next);
}
