"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The text fields of a form: what they hold, and what is wrong with them.
 * After a refused attempt the first wrong one has the focus, wherever on a
 * long form it is.
 */
export function useTexts<T extends Record<string, string>>(given: T) {
  type Errors = Partial<Record<keyof T, string>>;
  const form = useRef<HTMLFormElement>(null);
  const refused = useRef(false);
  // The page may bring a colleague's change while the form is open. It is
  // not taken for one made here, which would undo it.
  const [initial] = useState(given);
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Errors>({});
  useEffect(() => {
    if (!refused.current) return;
    refused.current = false;
    form.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
  }, [errors]);
  return {
    form,
    values,
    /** Shows what is wrong; true when nothing is. */
    accept: (wrong: Errors) => {
      refused.current = Object.keys(wrong).length > 0;
      setErrors(wrong);
      return !refused.current;
    },
    /** What was typed anew, compared with what the form began with. */
    changed: () =>
      Object.fromEntries(
        Object.entries(values).filter(
          ([name, text]) => text.trim() !== initial[name]!.trim(),
        ),
      ) as Partial<T>,
    field: (name: keyof T) => ({
      value: values[name]!,
      error: errors[name] ?? null,
      onChange: (text: string) => {
        setValues((now) => ({ ...now, [name]: text }));
        setErrors((now) => ({ ...now, [name]: undefined }));
      },
    }),
  };
}
