import { Globe, Mail, MapPin, Phone, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { mailLink, phoneLink, webLabel } from "@/lib/teams/customer-values";

/** How to reach somebody. The links open what the reader's own device uses. */
export function Ways({
  website,
  email,
  phone,
  city,
}: {
  website?: string | null;
  email: string | null;
  phone: string | null;
  city?: string | null;
}) {
  if (!website && !email && !phone && !city) return null;
  const dial = phone ? phoneLink(phone) : null;
  return (
    <ul className="customer-ways">
      {phone ? (
        <Way icon={Phone} label="Telefon">
          {dial ? <a href={dial}>{phone}</a> : phone}
        </Way>
      ) : null}
      {email ? (
        <Way icon={Mail} label="E-Mail">
          <a href={mailLink(email)}>{email}</a>
        </Way>
      ) : null}
      {website ? (
        <Way icon={Globe} label="Website">
          <a href={website} target="_blank" rel="noopener noreferrer">
            {webLabel(website)}
            <span className="sr-only"> (öffnet einen neuen Tab)</span>
          </a>
        </Way>
      ) : null}
      {city ? (
        <Way icon={MapPin} label="Ort">
          {city}
        </Way>
      ) : null}
    </ul>
  );
}

const Way = ({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon;
  label: string;
  children: ReactNode;
}) => (
  <li>
    <Icon size={14} aria-hidden="true" />
    <span className="sr-only">{label}: </span>
    <span className="wrap-anywhere">{children}</span>
  </li>
);
