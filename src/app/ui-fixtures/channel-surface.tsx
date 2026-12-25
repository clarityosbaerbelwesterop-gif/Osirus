"use client";

import dynamic from "next/dynamic";

// On its own, as team-surface.tsx.
export const ChannelFixture = dynamic(() =>
  import("./channel-fixtures").then((module) => module.ChannelFixture),
);
