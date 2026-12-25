"use client";

import { Minus, Plus } from "lucide-react";
import { useState } from "react";
import {
  MAX_TEAM_SEATS,
  MIN_TEAM_SEATS,
  SEAT_COUNT_MESSAGE,
  SEAT_PRICE_EUR,
  seatCountProblem,
  TEAM_PLAN_LABEL,
  TEAM_PLANS,
  type TeamPlan,
} from "@/lib/billing/team-plans";
import { euros, seatCount } from "@/lib/teams/words";
import { Button } from "../ui/button";
import { IconButton } from "../ui/icon-button";
import { teamRequest } from "./request";

/**
 * Choose plan and number of seats, then pay (or confirm the change) at
 * Stripe. The amount shown is the price per seat times the seats; what a
 * change costs today is on Stripe's page, before anything is booked.
 */
export function SeatBooking({
  plan: current,
  chosen,
  seats: booked,
  members,
  running,
  points,
}: {
  plan: TeamPlan | null;
  /** What the person came for; it stands selected. */
  chosen?: TeamPlan | null;
  seats: number;
  members: number;
  /** A subscription exists: this is a change, not a first booking. */
  running: boolean;
  /** What a seat of each plan brings, in a few words. */
  points: Record<TeamPlan, string[]>;
}) {
  const least = Math.max(MIN_TEAM_SEATS, members);
  const [plan, setPlan] = useState<TeamPlan>(chosen ?? current ?? "team");
  const [typed, setTyped] = useState(
    String(Math.max(least, running ? booked : 0)),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seats = /^\d{1,4}$/.test(typed.trim()) ? Number(typed) : 0;
  const problem = seatCountProblem(seats);
  const refusal = problem
    ? SEAT_COUNT_MESSAGE[problem]
    : seats < members
      ? `Dein Team hat ${members} Mitglieder. Entferne zuerst jemanden oder buche mindestens ${members} Plätze.`
      : null;
  const unchanged = running && plan === current && seats === booked;

  const change = (value: string) => {
    setTyped(value);
    setError(null);
  };
  const step = (by: number) =>
    change(
      String(Math.min(MAX_TEAM_SEATS, Math.max(least, (seats || least) + by))),
    );

  const submit = async () => {
    if (refusal) return setError(refusal);
    setBusy(true);
    setError(null);
    const answer = await teamRequest<{ url?: string }>(
      "/api/billing/checkout",
      "POST",
      { plan, seats },
    );
    if (answer.ok && answer.body.url) {
      window.location.assign(answer.body.url);
      return;
    }
    setBusy(false);
    setError(
      answer.ok
        ? "Die Buchung ließ sich nicht öffnen. Versuch es noch einmal."
        : answer.message,
    );
  };

  return (
    <form
      className="team-booking"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <fieldset className="fieldset">
        <legend className="field-label">Plan</legend>
        <div className="team-plans">
          {TEAM_PLANS.map((id) => (
            <label key={id} className="team-plan-option">
              <input
                type="radio"
                name="plan"
                value={id}
                checked={plan === id}
                onChange={() => {
                  setPlan(id);
                  setError(null);
                }}
              />
              <span className="team-plan-name">{TEAM_PLAN_LABEL[id]}</span>
              <span className="team-plan-price">
                <strong>{euros(SEAT_PRICE_EUR[id])}</strong> je Platz und Monat
              </span>
              <span className="team-plan-points">
                {points[id].map((point) => (
                  <span key={point}>{point}</span>
                ))}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="field">
        <label className="field-label" htmlFor="team-seats">
          Plätze
        </label>
        <div className="row">
          <IconButton
            label="Ein Platz weniger"
            icon={Minus}
            disabled={busy || seats <= least}
            onClick={() => step(-1)}
          />
          <input
            id="team-seats"
            className="input team-seats-input"
            inputMode="numeric"
            autoComplete="off"
            value={typed}
            aria-describedby="team-seats-hint"
            aria-invalid={error ? true : undefined}
            onChange={(event) => change(event.target.value)}
          />
          <IconButton
            label="Ein Platz mehr"
            icon={Plus}
            disabled={busy || seats >= MAX_TEAM_SEATS}
            onClick={() => step(1)}
          />
        </div>
        <p className="field-hint" id="team-seats-hint">
          {`Ein Platz je Mitglied, du eingeschlossen. Mindestens ${MIN_TEAM_SEATS}${
            members > MIN_TEAM_SEATS
              ? `, für deine ${members} Mitglieder ${members}`
              : ""
          }.`}
        </p>
      </div>
      <p className="team-total" role="status">
        {problem ? (
          SEAT_COUNT_MESSAGE[problem]
        ) : (
          <>
            {seatCount(seats)} × {euros(SEAT_PRICE_EUR[plan])} ={" "}
            <strong>{euros(seats * SEAT_PRICE_EUR[plan])}</strong> im Monat
          </>
        )}
      </p>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <div>
        <Button type="submit" variant="primary" disabled={busy || unchanged}>
          {busy
            ? "Stripe wird geöffnet…"
            : running
              ? "Änderung bei Stripe bestätigen"
              : "Weiter zur Zahlung"}
        </Button>
      </div>
    </form>
  );
}
