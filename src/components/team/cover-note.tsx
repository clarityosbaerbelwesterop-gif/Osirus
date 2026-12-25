"use client";

import { LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

const EVERY_MS = 10_000;
/** Five minutes; a report that takes longer is there on the next visit. */
const LOOKS = 30;

/**
 * The AI has this task in line or is writing its report: the page is read
 * again now and then, so the report appears without a reload.
 */
export function CoverNote({ name }: { name: string }) {
  const router = useRouter();
  const [looks, setLooks] = useState(0);
  useEffect(() => {
    if (looks >= LOOKS) return;
    const timer = setTimeout(() => {
      if (document.visibilityState === "visible") router.refresh();
      setLooks(looks + 1);
    }, EVERY_MS);
    return () => clearTimeout(timer);
  }, [looks, router]);
  return (
    <p className="notice notice-info">
      <LoaderCircle size={16} aria-hidden="true" className="spin" />
      {`Die KI vertritt ${name} und arbeitet an dieser Aufgabe. Ihr Bericht erscheint hier im Verlauf.`}
    </p>
  );
}
