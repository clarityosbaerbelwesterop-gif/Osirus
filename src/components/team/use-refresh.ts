"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

/**
 * Read the page again after a change. What is passed along (a form that
 * closes, a field that empties) happens together with the fresh page, so
 * nobody sees the former state in between.
 */
export function useRefresh() {
  const router = useRouter();
  const [refreshing, start] = useTransition();
  const refresh = (then?: () => void) =>
    start(() => {
      router.refresh();
      then?.();
    });
  return { refreshing, refresh };
}
