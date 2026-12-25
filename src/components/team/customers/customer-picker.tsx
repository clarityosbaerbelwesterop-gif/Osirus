"use client";

import { useState } from "react";
import type { CustomerRow } from "@/lib/teams/customer-types";
import { singleLine } from "@/lib/teams/plain-text";
import { Button } from "../../ui/button";
import { TextField } from "./text-field";
import { useAnswer } from "./use-answer";
import type { CustomerPage } from "./use-customer-pages";

export type Picked = Pick<CustomerRow, "id" | "name">;

/** Say which customer something is about: type a few letters, take one. */
export function CustomerPicker({
  value,
  onChange,
}: {
  value: Picked | null;
  onChange: (customer: Picked | null) => void;
}) {
  if (!value) return <Finder onPick={onChange} />;
  return (
    <div className="field">
      <span className="field-label">Kunde</span>
      <p className="customer-picked">
        <span className="wrap-anywhere">{value.name}</span>
        <Button
          size="sm"
          variant="ghost"
          autoFocus
          aria-label={`Ändern, gewählt ist ${value.name}`}
          onClick={() => onChange(null)}
        >
          Ändern
        </Button>
      </p>
    </div>
  );
}

const SHOWN = 6;

function Finder({ onPick }: { onPick: (customer: Picked) => void }) {
  const [text, setText] = useState("");
  const search = singleLine(text);
  const { answer, last, error, asking } = useAnswer<CustomerPage>(
    "/api/teams/customers/search",
    search ? { search } : null,
  );
  const page = answer ?? (asking ? last : null);
  const found = page?.customers.slice(0, SHOWN) ?? [];
  return (
    <div className="customer-finder">
      <TextField
        label="Kunde"
        type="search"
        autoFocus
        spellCheck={false}
        maxLength={160}
        placeholder="Name, Kontakt oder E-Mail"
        value={text}
        error={error}
        onChange={setText}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          // Enter takes the best match and does not send the form around it.
          event.preventDefault();
          if (answer && found[0]) onPick(found[0]);
        }}
      />
      {found.length ? (
        <ul className="customer-options" aria-label="Gefundene Kunden">
          {found.map((one) => (
            <li key={one.id}>
              <button type="button" onClick={() => onPick(one)}>
                <span className="wrap-anywhere">{one.name}</span>
                {one.city ? (
                  <span className="subtle wrap-anywhere">{one.city}</span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="field-hint" role="status">
        {!search || error
          ? ""
          : asking
            ? "Suche läuft."
            : !found.length
              ? "Nichts gefunden. Neue Kunden legst du unter „Kunden“ an."
              : (page?.customers.length ?? 0) > SHOWN
                ? "Es gibt mehr Treffer. Schreib weiter, um sie einzugrenzen."
                : ""}
      </p>
    </div>
  );
}
