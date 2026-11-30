/**
 * Versions of the legal texts a person must accept before using /app.
 * Bump a value when that text changes. Older acceptances then fail the
 * server check and the consent page is shown again.
 *
 * The pages themselves live under src/app/legal and are not edited here.
 */

import { AGE_CONFIRMATION_VERSION } from "./age";

/**
 * "age" is not a text but the confirmation of being 18 or over (from a date
 * of birth, see ./age.ts), kept and checked like the texts. The EULA is part
 * of the AGB since 2026-11-30 (§ 9); earlier "eula" rows stay as records.
 */
export const LEGAL_DOCUMENTS = ["terms", "privacy", "age"] as const;

export type LegalDocument = (typeof LEGAL_DOCUMENTS)[number];

export const LEGAL_VERSIONS: Record<LegalDocument, string> = {
  // 2026-11-30: the Rouge Agent left the service description (§ 2);
  // .2: the EULA became § 9 of the AGB.
  terms: "2026-11-30.2",
  // 2026-11-30: Rouge Agent removed, age verification (§ 4, § 25).
  privacy: "2026-11-30",
  age: AGE_CONFIRMATION_VERSION,
};

export type AcceptanceRow = {
  document: string;
  version: string;
};

/** Documents that are missing or accepted against an older text version. */
export function staleLegalDocuments(rows: readonly AcceptanceRow[]) {
  return LEGAL_DOCUMENTS.filter(
    (document) =>
      !rows.some(
        (row) =>
          row.document === document && row.version === LEGAL_VERSIONS[document],
      ),
  );
}

export function consentAllowsUse(rows: readonly AcceptanceRow[]) {
  return staleLegalDocuments(rows).length === 0;
}
