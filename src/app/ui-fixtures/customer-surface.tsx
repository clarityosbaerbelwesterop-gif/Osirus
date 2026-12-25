"use client";

import dynamic from "next/dynamic";

// On its own, as in team-surface.tsx: the other previews on this route must
// not carry the scripts of the customer screens.
export const CustomerFixture = dynamic(() =>
  import("./customer-fixtures").then((module) => module.CustomerFixture),
);
