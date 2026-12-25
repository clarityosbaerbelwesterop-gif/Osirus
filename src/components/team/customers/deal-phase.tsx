"use client";

import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown } from "lucide-react";
import { useState } from "react";
import {
  CUSTOMER_LIMITS,
  DEAL_PHASES,
  PHASE_LABEL,
  type DealPhase as Phase,
  type DealView,
} from "@/lib/teams/customer-types";
import { singleLine } from "@/lib/teams/plain-text";
import type { Tone } from "@/lib/ui/labels";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { cx } from "../../ui/cx";
import { teamRequest } from "../request";
import { useTaskNote } from "../task-notes";
import { useOpener } from "../use-opener";
import { useRefresh } from "../use-refresh";
import { TextField } from "./text-field";

const TONE: Record<Phase, Tone> = {
  new: "neutral",
  talking: "accent",
  offer: "accent",
  won: "success",
  lost: "neutral",
};

type Deal = Pick<DealView, "id" | "title" | "phase" | "lostReason">;

/**
 * The phase of a deal, and moving it on. A menu and not a field that stores
 * at once: the card moves with the phase, and with the arrow keys nobody
 * should have to carry it through every phase on the way.
 */
export function DealPhase({ deal, mayWork }: { deal: Deal; mayWork: boolean }) {
  const { id, title, phase, lostReason } = deal;
  const note = useTaskNote();
  const { refreshing, refresh } = useRefresh();
  const [sending, setSending] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trigger = useOpener(asking);
  const busy = sending || refreshing;

  const move = async (to: Phase, reason?: string) => {
    setSending(true);
    setError(null);
    const path = `/api/teams/deals/${id}`;
    const answer = await teamRequest(path, "PATCH", {
      phase: to,
      ...(reason === undefined ? {} : { lostReason: reason }),
    });
    setSending(false);
    if (!answer.ok) return setError(answer.message);
    refresh(() => {
      setAsking(false);
      note({
        text: `„${title}“ steht jetzt auf „${PHASE_LABEL[to]}“.`,
        undo: {
          path,
          change: { phase, ...(lostReason === null ? {} : { lostReason }) },
        },
      });
    });
  };

  if (!mayWork)
    return (
      <Badge tone={TONE[phase]} outline={phase === "lost"}>
        {PHASE_LABEL[phase]}
      </Badge>
    );
  return (
    <div className="deal-phase">
      {asking ? (
        <LostReason
          busy={busy}
          error={error}
          onCancel={() => {
            setAsking(false);
            setError(null);
          }}
          onSave={(reason) => void move("lost", reason)}
        />
      ) : (
        <>
          <Menu.Root>
            <Menu.Trigger
              ref={trigger}
              className={cx("deal-phase-trigger", `deal-phase-${TONE[phase]}`)}
              aria-label={`Phase von „${title}“: ${PHASE_LABEL[phase]}`}
              disabled={busy}
            >
              {PHASE_LABEL[phase]}
              <ChevronDown size={13} aria-hidden="true" />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner
                sideOffset={4}
                align="start"
                className="menu-positioner"
              >
                <Menu.Popup className="menu deal-phases">
                  <Menu.RadioGroup
                    value={phase}
                    onValueChange={(to: Phase) => {
                      if (to === phase) return;
                      // Lost needs a word about why; the field asks for it.
                      if (to === "lost") return setAsking(true);
                      void move(to);
                    }}
                  >
                    {DEAL_PHASES.map((one) => (
                      <Menu.RadioItem
                        key={one}
                        value={one}
                        className="menu-item"
                        closeOnClick
                      >
                        <span>{PHASE_LABEL[one]}</span>
                        <Menu.RadioItemIndicator className="menu-check">
                          <Check size={14} aria-hidden="true" />
                        </Menu.RadioItemIndicator>
                      </Menu.RadioItem>
                    ))}
                  </Menu.RadioGroup>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
          {error ? (
            <p className="field-error" role="alert">
              {error}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

function LostReason({
  busy,
  error,
  onCancel,
  onSave,
}: {
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSave: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  return (
    <form
      className="deal-lost"
      aria-label="Vorgang verloren"
      onSubmit={(event) => {
        event.preventDefault();
        if (singleLine(reason)) return onSave(reason);
        setMissing(true);
        event.currentTarget.querySelector("input")?.focus();
      }}
    >
      <TextField
        label="Woran lag es?"
        autoFocus
        maxLength={CUSTOMER_LIMITS.lostReason}
        placeholder="Zum Beispiel: zu teuer"
        value={reason}
        error={
          missing ? "Schreib ein paar Worte, dann lernt ihr daraus." : error
        }
        onChange={(text) => {
          setReason(text);
          setMissing(false);
        }}
      />
      <div className="row row-wrap">
        <Button type="submit" variant="primary" size="sm" disabled={busy}>
          Als verloren speichern
        </Button>
        <Button size="sm" disabled={busy} onClick={onCancel}>
          Abbrechen
        </Button>
      </div>
    </form>
  );
}
