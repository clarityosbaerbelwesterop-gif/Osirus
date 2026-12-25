"use client";

import type { CodingPermission } from "@/lib/coding/intent";

/**
 * How much Osirus may do without asking, as one switch with three positions
 * (owner's review 2026-12-15). It replaces two toggles that could both look
 * on at once. Native radios: arrow keys move the choice, and the label is
 * the accessible name. The hints say exactly what each position lets
 * through (coding/intent.ts).
 */
export const PERMISSION_OPTIONS: ReadonlyArray<{
  id: CodingPermission;
  label: string;
  hint: string;
}> = [
  {
    id: "ask",
    label: "Mit Freigabe",
    hint: "Osirus fragt vor jeder Dateiänderung, jedem Befehl und bevor etwas zu GitHub zurückgeschrieben wird. Lesen geht ohne Rückfrage.",
  },
  {
    id: "accept-edits",
    label: "Änderungen erlauben",
    hint: "Osirus ändert Dateien ohne Rückfrage. Löschen, Umbenennen, Befehle und das Zurückschreiben zu GitHub fragen weiter.",
  },
  {
    id: "autonomous",
    label: "Autonom",
    hint: "Arbeitet ohne Rückfragen in seiner Sandbox, auch wenn du die Seite verlässt, und liefert am Ende einen Pull Request auf einem neuen Branch, nie direkt auf main.",
  },
];

export function PermissionSwitch(props: {
  value: CodingPermission;
  onChange: (next: CodingPermission) => void;
  /** Other words for a position, where it lets through something else. */
  hintFor?: (id: CodingPermission) => string;
}) {
  return (
    <div
      className="segmented code-permission"
      role="radiogroup"
      aria-label="Freigabe"
    >
      {PERMISSION_OPTIONS.map((option) => (
        <label
          key={option.id}
          title={props.hintFor?.(option.id) ?? option.hint}
        >
          <input
            type="radio"
            name="code-permission"
            value={option.id}
            checked={props.value === option.id}
            onChange={() => props.onChange(option.id)}
          />
          {option.label}
        </label>
      ))}
    </div>
  );
}
