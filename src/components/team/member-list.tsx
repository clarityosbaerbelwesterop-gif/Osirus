"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  canManage,
  GIVEN_ROLES,
  ROLE_HINT,
  ROLE_LABEL,
  type GivenRole,
  type MemberView,
  type TeamView,
} from "@/lib/teams/types";
import { initials } from "@/lib/teams/words";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { Field } from "../ui/field";
import { teamRequest } from "./request";

/** Everyone in the team, with what the person looking at it may change. */
export function MemberList({
  team,
  members,
}: {
  team: Pick<TeamView, "name" | "me">;
  members: MemberView[];
}) {
  return (
    <ul className="item-list" aria-label="Mitglieder">
      {members.map((member) => (
        <MemberRow key={member.userId} team={team} member={member} />
      ))}
    </ul>
  );
}

function MemberRow({
  team,
  member,
}: {
  team: Pick<TeamView, "name" | "me">;
  member: MemberView;
}) {
  const router = useRouter();
  const me = member.userId === team.me.userId;
  const admin = canManage(team.me.role);
  const lead = member.role === "owner";
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  return (
    <li className="item team-member">
      <span className="avatar" aria-hidden="true">
        {initials(member.name)}
      </span>
      <div className="item-body">
        <p className="item-title">
          <span className="wrap-anywhere">{member.name}</span>
          {me ? <span className="subtle"> (du)</span> : null}
        </p>
        <p className="team-member-badges">
          <Badge tone={lead ? "accent" : "neutral"} outline={!lead}>
            {ROLE_LABEL[member.role]}
          </Badge>
          {member.seated ? null : <Badge tone="warning">Ohne Platz</Badge>}
        </p>
        {member.jobTitle || member.email ? (
          <p className="item-meta wrap-anywhere">
            {[member.jobTitle, member.email].filter(Boolean).join(" · ")}
          </p>
        ) : null}
        {editing ? (
          <MemberForm
            member={member}
            mayGiveRole={admin && !lead}
            onDone={(message) => {
              setEditing(false);
              setNote(message);
              if (message) router.refresh();
            }}
            leave={
              lead
                ? null
                : me
                  ? {
                      label: "Team verlassen",
                      title: `„${team.name}“ verlassen?`,
                      text: "Du verlierst den Zugang zum Team und den Plan, den dein Platz mitbringt. Deine eigenen Chats, Bots und Projekte bleiben.",
                    }
                  : admin
                    ? {
                        label: "Aus dem Team entfernen",
                        title: `${member.name} entfernen?`,
                        text: "Der Platz wird frei. Die Person verliert den Zugang zum Team und den Plan, den der Platz mitbringt; ihre eigenen Chats, Bots und Projekte behält sie.",
                      }
                    : null
            }
          />
        ) : null}
        <p className="team-note" role="status">
          {note}
        </p>
      </div>
      {(me || admin) && !editing ? (
        <div className="item-side">
          <Button
            size="sm"
            variant="ghost"
            aria-label={
              me ? "Deine Angaben bearbeiten" : `${member.name} bearbeiten`
            }
            onClick={() => {
              setNote(null);
              setEditing(true);
            }}
          >
            Bearbeiten
          </Button>
        </div>
      ) : null}
    </li>
  );
}

function MemberForm({
  member,
  mayGiveRole,
  leave,
  onDone,
}: {
  member: MemberView;
  mayGiveRole: boolean;
  /** Removing this person, or leaving, when the reader may. */
  leave: { label: string; title: string; text: string } | null;
  onDone: (message: string | null) => void;
}) {
  const router = useRouter();
  const [jobTitle, setJobTitle] = useState(member.jobTitle ?? "");
  const [role, setRole] = useState(member.role);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const path = `/api/teams/members/${member.userId}`;

  const save = async () => {
    const change = {
      ...(jobTitle.trim() !== (member.jobTitle ?? "") ? { jobTitle } : {}),
      ...(mayGiveRole && role !== member.role ? { role } : {}),
    };
    if (!Object.keys(change).length) return onDone(null);
    setBusy(true);
    setError(null);
    const answer = await teamRequest(path, "PATCH", change);
    setBusy(false);
    if (!answer.ok) return setError(answer.message);
    onDone("Gespeichert.");
  };
  const remove = async () => {
    setBusy(true);
    setError(null);
    const answer = await teamRequest(path, "DELETE");
    setBusy(false);
    if (!answer.ok) return setError(answer.message);
    router.refresh();
  };

  return (
    <form
      className="team-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Field label="Funktion">
        {(props) => (
          <input
            {...props}
            className="input"
            value={jobTitle}
            maxLength={80}
            placeholder="z. B. Vertrieb"
            autoComplete="organization-title"
            onChange={(event) => setJobTitle(event.target.value)}
          />
        )}
      </Field>
      {mayGiveRole ? (
        <Field label="Rolle" hint={ROLE_HINT[role as GivenRole]}>
          {(props) => (
            <select
              {...props}
              className="select"
              value={role}
              onChange={(event) => setRole(event.target.value as GivenRole)}
            >
              {GIVEN_ROLES.map((given) => (
                <option key={given} value={given}>
                  {ROLE_LABEL[given]}
                </option>
              ))}
            </select>
          )}
        </Field>
      ) : null}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="row row-wrap">
        <Button type="submit" variant="primary" size="sm" disabled={busy}>
          Speichern
        </Button>
        <Button size="sm" disabled={busy} onClick={() => onDone(null)}>
          Abbrechen
        </Button>
        {leave ? (
          <ConfirmDialog
            trigger={
              <button
                type="button"
                className="btn btn-danger-quiet btn-sm"
                disabled={busy}
              >
                {leave.label}
              </button>
            }
            title={leave.title}
            description={leave.text}
            confirmLabel={leave.label}
            onConfirm={() => void remove()}
          />
        ) : null}
      </div>
    </form>
  );
}
