import type { ComponentProps, ReactNode } from "react";
import { Field } from "../../ui/field";

type Shared = {
  label: string;
  hint?: ReactNode;
  value: string;
  error?: string | null;
  onChange: (text: string) => void;
};

/**
 * One line of text with its label. Never filled in by the browser: what it
 * offers is the address of the person typing, not of their customer.
 */
export function TextField({
  label,
  hint,
  value,
  error,
  onChange,
  ...input
}: Shared & Omit<ComponentProps<"input">, keyof Shared>) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(props) => (
        <input
          className="input"
          autoComplete="off"
          {...input}
          {...props}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}

export function TextArea({
  label,
  hint,
  value,
  error,
  onChange,
  ...textarea
}: Shared & Omit<ComponentProps<"textarea">, keyof Shared>) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(props) => (
        <textarea
          className="textarea"
          rows={4}
          {...textarea}
          {...props}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </Field>
  );
}
