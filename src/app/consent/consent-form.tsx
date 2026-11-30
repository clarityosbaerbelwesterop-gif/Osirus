"use client";

import { useActionState } from "react";
import { latestAdultBirthDate } from "@/lib/legal/age";
import type { LegalDocument } from "@/lib/legal/versions";
import { acceptLegalDocuments } from "./actions";

const FIELDS: {
  name: Exclude<LegalDocument, "age">;
  label: string;
  href: string;
}[] = [
  { name: "terms", label: "Ich akzeptiere die AGB", href: "/legal/terms" },
  {
    name: "eula",
    label: "Ich akzeptiere die EULA",
    href: "/legal/eula",
  },
  {
    name: "privacy",
    label: "Ich habe die Datenschutzerklärung gelesen",
    href: "/legal/privacy",
  },
];

/**
 * What is missing, and only that: a new account confirms everything, an
 * existing one what changed since (a new text version, the age check).
 */
export function ConsentForm(props: {
  versions: Record<LegalDocument, string>;
  missing: readonly LegalDocument[];
}) {
  const [state, action, pending] = useActionState(acceptLegalDocuments, null);
  const fields = FIELDS.filter((field) => props.missing.includes(field.name));
  return (
    <form action={action}>
      {props.missing.includes("age") ? (
        <label>
          Geburtsdatum
          <input
            name="birthDate"
            type="date"
            autoComplete="bday"
            min="1900-01-01"
            max={latestAdultBirthDate()}
            aria-describedby="birth-date-hint"
            suppressHydrationWarning
            required
          />
          <span id="birth-date-hint" className="subtle">
            Osirus ist ab 18 Jahren. Gespeichert wird nur, dass du volljährig
            bist, nicht das Datum.
          </span>
        </label>
      ) : null}
      {fields.map((field) => (
        <label key={field.name}>
          <input name={field.name} type="checkbox" /> {field.label}{" "}
          <a href={field.href}>Text</a>
          <span className="subtle"> Fassung {props.versions[field.name]}</span>
        </label>
      ))}
      {state?.error ? (
        <p className="form-error" role="alert">
          {state.error}
        </p>
      ) : null}
      <button
        type="submit"
        className="btn btn-primary auth-submit"
        disabled={pending}
      >
        {pending ? "Speichern…" : "Weiter"}
      </button>
    </form>
  );
}
