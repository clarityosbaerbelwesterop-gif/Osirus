"use client";

import dynamic from "next/dynamic";

// Two pages of the product, loaded for their own surfaces only: the fixture
// route is measured with the chat, which does not carry them (see
// connections-surface.tsx).
export const CloudAgentsHomeSurface = dynamic(() =>
  import("@/components/cloud-agents/cloud-agents-home").then(
    (module) => module.CloudAgentsHome,
  ),
);

export const CloudAgentSurface = dynamic(() =>
  import("@/components/cloud-agents/cloud-agent-view").then(
    (module) => module.CloudAgentView,
  ),
);
