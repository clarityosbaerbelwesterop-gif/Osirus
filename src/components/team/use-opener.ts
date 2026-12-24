"use client";

import { useEffect, useRef } from "react";

/**
 * For the button that opens a form in place of itself: once the form is
 * gone, the focus returns to the button instead of the top of the page.
 */
export function useOpener(open: boolean) {
  const opener = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (!open && wasOpen.current) opener.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return opener;
}
