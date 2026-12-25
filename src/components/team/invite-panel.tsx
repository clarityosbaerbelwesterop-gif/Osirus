"use client";

import { Check, Copy, UserPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  GIVEN_ROLES,
  INVITATION_DAYS,
  ROLE_HINT,
  ROLE_LABEL,
  type GivenRole,
  type InvitationView,
} from "@/lib/teams/types";
import { longDate } from "@/lib/teams/words";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { Field } from "../ui/field";
import { teamRequest } from "./request";

type Created = { link: string; code: string; mailed: boolean | null };

/** Invite by link, and the invitations nobody has accepted yet. */
export function InvitePanel({
  invitations,
  canInvite,
  mailAvailable,
}: {
  invitations: InvitationView[];
  /** The team is active and has a free seat. */
  canInvite: boolean;
  mailAvailable: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  return (
    <>
      {created ? (
        <InvitationLink created={created} onDone={() => setCreated(null)} />
      ) : asking ? (
        <InviteForm
          mailAvailable={mailAvailable}
          onCancel={() => setAsking(false)}
          onCreated={(result) => {
            setAsking(false);
            setCreated(result);
          }}
        />
      ) : canInvite ? (
        <div>
          <Button
            variant="primary"
            icon={UserPlus}
            onClick={() => setAsking(true)}
          >
            Mitglied einladen
          </Button>
        </div>
      ) : null}
      {invitations.length ? (
        <div className="stack">
          <h3 className="team-subheading">Offene Einladungen</h3>
          <ul className="item-list">
            {invitations.map((invitation) => (
              <OpenInvitation key={invitation.id} invitation={invitation} />
            ))}
          </ul>
          <p className="subtle">
            Eine offene Einladung hält keinen Platz frei; besetzt ist er erst,
            wenn die Person beitritt.
          </p>
        </div>
      ) : null}
    </>
  );
}

function InviteForm({
  mailAvailable,
  onCancel,
  onCreated,
}: {
  mailAvailable: boolean;
  onCancel: () => void;
  onCreated: (created: Created) => void;
}) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<GivenRole>("member");
  const [sendMail, setSendMail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    const answer = await teamRequest<Created>(
      "/api/teams/invitations",
      "POST",
      {
        role,
        email: email.trim(),
        sendMail: Boolean(mailAvailable && sendMail && email.trim()),
      },
    );
    setBusy(false);
    if (!answer.ok)
      return setError(
        answer.error === "invalid_request"
          ? "Prüfe die E-Mail-Adresse, oder lass das Feld leer."
          : answer.message,
      );
    onCreated(answer.body);
    router.refresh();
  };

  return (
    <form
      className="team-form team-form-boxed"
      aria-label="Mitglied einladen"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Field
        label="E-Mail-Adresse (freiwillig)"
        hint="Nur eine Notiz, damit du die Einladung wiedererkennst."
        error={error}
      >
        {(props) => (
          <input
            {...props}
            className="input"
            type="email"
            value={email}
            maxLength={254}
            autoComplete="off"
            onChange={(event) => setEmail(event.target.value)}
          />
        )}
      </Field>
      <Field label="Rolle" hint={ROLE_HINT[role]}>
        {(props) => (
          <select
            {...props}
            className="select"
            value={role}
            onChange={(event) => setRole(event.target.value as GivenRole)}
          >
            {[...GIVEN_ROLES].reverse().map((given) => (
              <option key={given} value={given}>
                {ROLE_LABEL[given]}
              </option>
            ))}
          </select>
        )}
      </Field>
      {mailAvailable ? (
        <label className="check">
          <input
            type="checkbox"
            checked={sendMail && Boolean(email.trim())}
            disabled={!email.trim()}
            onChange={(event) => setSendMail(event.target.checked)}
          />
          <span>Den Link auch an diese Adresse mailen</span>
        </label>
      ) : null}
      <div className="row row-wrap">
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Wird erstellt…" : "Link erstellen"}
        </Button>
        <Button disabled={busy} onClick={onCancel}>
          Abbrechen
        </Button>
      </div>
    </form>
  );
}

/** The link, shown once: only its fingerprint is stored. */
function InvitationLink({
  created,
  onDone,
}: {
  created: Created;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(created.link);
      setCopied(true);
    } catch {
      // No access to the clipboard: the link is there to select by hand.
      setCopied(false);
    }
  };
  return (
    <section
      className="team-form team-form-boxed"
      aria-labelledby="invitation-link-heading"
    >
      <h3 className="team-subheading" id="invitation-link-heading">
        Die Einladung ist fertig
      </h3>
      <Field
        label="Einladungslink"
        hint={`Er gilt ${INVITATION_DAYS} Tage und für eine Person. Schick ihn der Person jetzt: Später lässt er sich nicht noch einmal anzeigen, nur zurückziehen.`}
      >
        {(props) => (
          <input
            {...props}
            className="input"
            readOnly
            value={created.link}
            onFocus={(event) => event.target.select()}
          />
        )}
      </Field>
      <p className="subtle">
        Zum Eintippen unter „Team“: <code>{created.code}</code>
      </p>
      {created.mailed === null ? null : (
        <p className="subtle">
          {created.mailed
            ? "Eine E-Mail mit dem Link ist unterwegs."
            : "Die E-Mail ging nicht raus. Schick den Link bitte selbst."}
        </p>
      )}
      <div className="row row-wrap">
        <Button
          variant="primary"
          icon={copied ? Check : Copy}
          onClick={() => void copy()}
        >
          {copied ? "Kopiert" : "Link kopieren"}
        </Button>
        <Button onClick={onDone}>Fertig</Button>
        <span className="sr-only" role="status">
          {copied ? "Der Link ist kopiert." : ""}
        </span>
      </div>
    </section>
  );
}

function OpenInvitation({ invitation }: { invitation: InvitationView }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const who = invitation.email ?? "Ohne Notiz";
  const withdraw = async () => {
    setBusy(true);
    setError(null);
    const answer = await teamRequest(
      `/api/teams/invitations/${invitation.id}`,
      "DELETE",
    );
    setBusy(false);
    if (!answer.ok) setError(answer.message);
    router.refresh();
  };
  return (
    <li className="item">
      <UserPlus size={16} aria-hidden="true" />
      <div className="item-body">
        <p className="item-title wrap-anywhere">{who}</p>
        <p className="item-meta">
          {ROLE_LABEL[invitation.role]} ·{" "}
          {invitation.expired ? (
            <Badge tone="warning">Abgelaufen</Badge>
          ) : (
            `gilt bis ${longDate(invitation.expiresAt)}`
          )}
        </p>
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div className="item-side">
        <ConfirmDialog
          trigger={
            <button
              type="button"
              className="btn btn-danger-quiet btn-sm"
              disabled={busy}
              aria-label={`Einladung zurückziehen: ${who}`}
            >
              {invitation.expired ? "Entfernen" : "Zurückziehen"}
            </button>
          }
          title="Einladung zurückziehen?"
          description="Der Link funktioniert danach nicht mehr."
          confirmLabel="Einladung zurückziehen"
          onConfirm={() => void withdraw()}
        />
      </div>
    </li>
  );
}
