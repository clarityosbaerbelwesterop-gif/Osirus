import "server-only";
import { queryAs } from "@/lib/db/client";
import {
  LEGAL_DOCUMENTS,
  LEGAL_VERSIONS,
  consentAllowsUse,
  type AcceptanceRow,
  type LegalDocument,
} from "./versions";

export async function legalAcceptances(userId: string) {
  return queryAs<AcceptanceRow>(
    userId,
    `select document, version
       from osirus.legal_acceptances
      where user_id = $1::uuid`,
    [userId],
  );
}

export async function consentIsCurrent(userId: string) {
  try {
    const rows = await legalAcceptances(userId);
    return consentAllowsUse(rows);
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    if (
      code === "42P01" ||
      (error instanceof Error &&
        /legal_acceptances.*does not exist/i.test(error.message))
    ) {
      return true;
    }
    throw error;
  }
}

/**
 * Records the current version of every required document (or of the ones
 * given: the consent page records only what it asked for, so earlier
 * acceptances keep their time). Call only after the person confirmed each
 * one, the age from a date of birth (./age.ts).
 */
export async function recordCurrentConsent(
  userId: string,
  documents: readonly LegalDocument[] = LEGAL_DOCUMENTS,
) {
  for (const document of documents) {
    await recordConsent(userId, document, LEGAL_VERSIONS[document]);
  }
}

export async function recordConsent(
  userId: string,
  document: LegalDocument,
  version: string,
) {
  await queryAs(
    userId,
    `insert into osirus.legal_acceptances (user_id, document, version, accepted_at)
     values ($1::uuid, $2, $3, now())
     on conflict (user_id, document) do update
       set version = excluded.version,
           accepted_at = now()`,
    [userId, document, version],
  );
}
