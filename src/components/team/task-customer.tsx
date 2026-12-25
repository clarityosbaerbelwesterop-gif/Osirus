"use client";

import Link from "next/link";
import { useState } from "react";
import type { TaskAbout } from "@/lib/teams/task-types";
import { Button } from "../ui/button";
import { Field } from "../ui/field";
import { CustomerPicker, type Picked } from "./customers/customer-picker";
import { customerHref } from "./customers/views";
import { useChoices } from "./use-choices";
import { useOpener } from "./use-opener";

/** The customer a task is about, and which of their deals: stored at once. */
export function TaskCustomer({
  taskId,
  about,
  deals,
  mayWork,
}: {
  taskId: string;
  about: TaskAbout | null;
  /** What the task could belong to at this customer. */
  deals: { id: string; title: string }[];
  mayWork: boolean;
}) {
  const { shown, change, error, saved } = useChoices<{
    about: Pick<TaskAbout, "customerId" | "dealId"> | null;
  }>(`/api/teams/tasks/${taskId}`, {
    about: about && { customerId: about.customerId, dealId: about.dealId },
  });
  const [choosing, setChoosing] = useState(false);
  const [picked, setPicked] = useState<Picked | null>(null);
  const opener = useOpener(choosing);
  const now = shown.about;
  // The page knows the stored one; whoever was just chosen is known here.
  const known = now?.customerId === about?.customerId;
  const choose = (customer: Picked | null) => {
    setPicked(customer);
    setChoosing(false);
    void change({
      about: customer && { customerId: customer.id, dealId: null },
    });
  };

  return (
    <div className="stack task-customer">
      {choosing ? (
        <>
          <CustomerPicker value={null} onChange={choose} />
          <div className="row row-wrap">
            {now ? (
              <Button size="sm" onClick={() => choose(null)}>
                Zuordnung entfernen
              </Button>
            ) : null}
            <Button size="sm" onClick={() => setChoosing(false)}>
              Abbrechen
            </Button>
          </div>
        </>
      ) : (
        <div className="field">
          <span className="field-label">Kunde</span>
          <div className="customer-picked">
            {now ? (
              <Link
                className="wrap-anywhere"
                href={customerHref(
                  now.customerId,
                  (known && now.dealId) || undefined,
                )}
              >
                {known ? about?.customerName : picked?.name}
              </Link>
            ) : (
              <span className="subtle">Keiner</span>
            )}
            {mayWork ? (
              <Button
                ref={opener}
                size="sm"
                variant="ghost"
                aria-label={now ? "Ändern: Kunde" : "Zuordnen: Kunde"}
                onClick={() => setChoosing(true)}
              >
                {now ? "Ändern" : "Zuordnen"}
              </Button>
            ) : null}
          </div>
        </div>
      )}
      {now && known && !choosing && (deals.length || now.dealId) ? (
        <Field label="Vorgang">
          {(props) => (
            <select
              {...props}
              className="select"
              value={now.dealId ?? ""}
              disabled={!mayWork}
              onChange={(event) =>
                void change({
                  about: {
                    customerId: now.customerId,
                    dealId: event.target.value || null,
                  },
                })
              }
            >
              <option value="">Keiner</option>
              {deals.map((deal) => (
                <option key={deal.id} value={deal.id}>
                  {deal.title}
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
      <p className="team-note" role="status">
        {saved ? "Gespeichert." : ""}
      </p>
    </div>
  );
}
