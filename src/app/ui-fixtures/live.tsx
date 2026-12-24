"use client";

import dynamic from "next/dynamic";

/** Fixture only. Loaded on its own, so the other previews do not carry it. */
export const LiveFixture = dynamic(() =>
  import("./live-scenes").then(({ LiveScenes }) => LiveScenes),
);
