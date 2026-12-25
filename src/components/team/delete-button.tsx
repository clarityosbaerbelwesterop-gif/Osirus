"use client";

import { Trash2 } from "lucide-react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { teamRequest } from "./request";
import { useRefresh } from "./use-refresh";

/** Delete something after asking, with what goes along said beforehand. */
export function DeleteButton({
  path,
  label,
  name,
  title,
  small = false,
  next,
  onDeleted,
  children,
}: {
  /** The route that deletes it. */
  path: string;
  label: string;
  /** What is deleted, for whoever hears the button and not its place. */
  name?: string;
  title: string;
  /** One of many in a list: only its sign is shown. */
  small?: boolean;
  /** Where to go when the page itself is gone. */
  next?: Route;
  onDeleted?: () => void;
  children: ReactNode;
}) {
  const router = useRouter();
  const { refresh } = useRefresh();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  // The row goes, and the focus with it: it continues at the list's heading.
  const heading = useRef<HTMLElement | null>(null);
  useEffect(() => () => heading.current?.focus(), []);

  const remove = async () => {
    setBusy(true);
    setError(null);
    const answer = await teamRequest(path, "DELETE");
    if (!answer.ok) {
      setBusy(false);
      return setError(answer.message);
    }
    if (next) {
      router.replace(next);
      return router.refresh();
    }
    heading.current =
      box.current
        ?.closest("section")
        ?.querySelector<HTMLElement>("[tabindex='-1']") ?? null;
    refresh(onDeleted);
  };

  return (
    <div className="stack" ref={box}>
      <div>
        <ConfirmDialog
          trigger={
            <button
              type="button"
              className={
                small ? "icon-btn icon-btn-sm" : "btn btn-danger-quiet btn-sm"
              }
              aria-label={name ? `${label}: ${name}` : undefined}
              title={small ? label : undefined}
              disabled={busy}
            >
              {small ? <Trash2 size={14} aria-hidden="true" /> : label}
            </button>
          }
          title={title}
          description={children}
          confirmLabel="Endgültig löschen"
          onConfirm={() => void remove()}
        />
      </div>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
