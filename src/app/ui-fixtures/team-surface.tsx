"use client";

import dynamic from "next/dynamic";

// On its own, as in connections-surface.tsx: the other previews on this
// route must not carry the team hub's scripts.
export const TeamFixture = dynamic(() =>
  import("./team-fixtures").then((module) => module.TeamFixture),
);
