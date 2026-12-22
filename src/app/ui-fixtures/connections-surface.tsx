"use client";

import dynamic from "next/dynamic";

// In the product the connections page and the chat are separate routes; on
// the fixture route the chat would otherwise carry this page's scripts too,
// and its script budget would measure them.
export const ConnectionsSurface = dynamic(() =>
  import("@/components/connections/connections-view").then(
    (module) => module.ConnectionsView,
  ),
);
