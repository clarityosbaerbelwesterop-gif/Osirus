"use client";

import { useShell } from "../shell/shell-context";
import { firstName } from "@/lib/ui/names";
import { OsirusMark } from "../shell/osirus-mark";

/**
 * Empty Chat. One mark and the signed-in person's first name. The composer
 * sits under this column. The product name is not the heading.
 */
export function ChatHome() {
  const name = firstName(useShell().user.name);
  return (
    <div className="home home-calm">
      <OsirusMark size={44} />
      <p className="home-title">
        {name ? `Wieder am Start, ${name}` : "Wieder am Start"}
      </p>
    </div>
  );
}
