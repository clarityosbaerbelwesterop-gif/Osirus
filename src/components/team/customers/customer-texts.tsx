import {
  CUSTOMER_LIMITS,
  type ContactView,
  type CustomerKind,
  type CustomerView,
} from "@/lib/teams/customer-types";
import { mailAddress, webAddress } from "@/lib/teams/customer-values";
import { singleLine } from "@/lib/teams/plain-text";
import { TextArea, TextField } from "./text-field";
import type { useTexts } from "./use-texts";

// What is typed about a company, a private customer or a contact: the same
// fields when somebody is added and when they are changed.

type PersonTexts = {
  name: string;
  jobTitle: string;
  email: string;
  phone: string;
  note: string;
};
export type CustomerTexts = PersonTexts & { website: string; city: string };

export const personTexts = (of?: ContactView): PersonTexts => ({
  name: of?.name ?? "",
  jobTitle: of?.jobTitle ?? "",
  email: of?.email ?? "",
  phone: of?.phone ?? "",
  note: of?.note ?? "",
});

export const customerTexts = (of?: CustomerView): CustomerTexts => ({
  name: of?.name ?? "",
  jobTitle: of?.jobTitle ?? "",
  website: of?.website ?? "",
  email: of?.email ?? "",
  phone: of?.phone ?? "",
  city: of?.city ?? "",
  note: of?.note ?? "",
});

/** What the server would refuse, said before it is asked. */
export const wrongTexts = (typed: {
  name: string;
  email: string;
  website?: string;
}) => ({
  ...(singleLine(typed.name) ? {} : { name: "Hier fehlt der Name." }),
  ...(typed.website?.trim() && !webAddress(typed.website)
    ? {
        website:
          "Das ist keine Webadresse. Richtig ist zum Beispiel muster.de.",
      }
    : {}),
  ...(typed.email.trim() && !mailAddress(typed.email)
    ? {
        email:
          "Das ist keine E-Mail-Adresse. Richtig ist zum Beispiel info@muster.de.",
      }
    : {}),
});

type FieldOf<T extends Record<string, string>> = ReturnType<
  typeof useTexts<T>
>["field"];

export function CustomerTextFields({
  kind,
  field,
}: {
  kind: CustomerKind;
  field: FieldOf<CustomerTexts>;
}) {
  return (
    <>
      <TextField
        label={kind === "company" ? "Name der Firma" : "Vor- und Nachname"}
        autoFocus
        maxLength={CUSTOMER_LIMITS.name}
        {...field("name")}
      />
      <div className="team-fields">
        {kind === "company" ? (
          <TextField
            label="Website (freiwillig)"
            inputMode="url"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={CUSTOMER_LIMITS.website}
            {...field("website")}
          />
        ) : (
          <TextField
            label="Funktion (freiwillig)"
            maxLength={CUSTOMER_LIMITS.jobTitle}
            {...field("jobTitle")}
          />
        )}
        <MailField {...field("email")} />
        <PhoneField {...field("phone")} />
        <TextField
          label="Ort (freiwillig)"
          maxLength={CUSTOMER_LIMITS.city}
          {...field("city")}
        />
      </div>
      <NoteField {...field("note")} />
    </>
  );
}

export function ContactTextFields({ field }: { field: FieldOf<PersonTexts> }) {
  return (
    <>
      <TextField
        label="Vor- und Nachname"
        autoFocus
        maxLength={CUSTOMER_LIMITS.name}
        {...field("name")}
      />
      <TextField
        label="Funktion (freiwillig)"
        maxLength={CUSTOMER_LIMITS.jobTitle}
        {...field("jobTitle")}
      />
      <MailField {...field("email")} />
      <PhoneField {...field("phone")} />
      <NoteField {...field("note")} />
    </>
  );
}

type FieldProps = ReturnType<FieldOf<PersonTexts>>;

const MailField = (props: FieldProps) => (
  <TextField
    label="E-Mail (freiwillig)"
    type="text"
    inputMode="email"
    autoCapitalize="none"
    spellCheck={false}
    maxLength={CUSTOMER_LIMITS.email}
    {...props}
  />
);

const PhoneField = (props: FieldProps) => (
  <TextField
    label="Telefon (freiwillig)"
    type="tel"
    maxLength={CUSTOMER_LIMITS.phone}
    {...props}
  />
);

const NoteField = (props: FieldProps) => (
  <TextArea
    label="Notiz (freiwillig)"
    rows={3}
    maxLength={CUSTOMER_LIMITS.note}
    {...props}
  />
);
