"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

/** How often the page looks again, two seconds apart. */
const LOOKS = 5;

/**
 * Back from Stripe after a confirmed change of seats. Stripe reports the
 * change to Osirus on its own, usually within seconds: the page is read
 * again a few times, and says so meanwhile.
 */
export function SeatsChanged() {
  const router = useRouter();
  const [looks, setLooks] = useState(0);
  useEffect(() => {
    if (looks >= LOOKS) {
      // Done: a reload of the page is an ordinary visit again.
      window.history.replaceState(null, "", "/app/team/plan");
      return;
    }
    const timer = setTimeout(() => {
      router.refresh();
      setLooks(looks + 1);
    }, 2_000);
    return () => clearTimeout(timer);
  }, [looks, router]);
  return (
    <p className="notice notice-info" role="status">
      {looks < LOOKS
        ? "Danke! Stripe meldet uns die Änderung, das dauert meist nur ein paar Sekunden."
        : "Die Änderung ist bei Stripe bestätigt. Siehst du hier noch den alten Stand, lade die Seite in einer Minute neu."}
    </p>
  );
}
