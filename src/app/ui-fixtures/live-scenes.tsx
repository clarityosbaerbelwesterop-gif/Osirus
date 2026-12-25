"use client";

import { useState } from "react";
import { LiveScreen } from "@/components/live/live-screen";
import { LiveView, type LiveActions } from "@/components/live/live-view";
import { LIVE_SCENES } from "./live-data";

const nothing = () => undefined;
const ACTIONS: LiveActions = {
  say: nothing,
  stop: nothing,
  control: nothing,
  decide: nothing,
  retry: nothing,
  input: nothing,
  answer: nothing,
  fresh: nothing,
  resume: nothing,
};

/** One moment of a session that stands still. */
function Still({ surface }: { surface: keyof typeof LIVE_SCENES }) {
  const [draft, setDraft] = useState("");
  const screen = LIVE_SCENES[surface];
  return (
    <LiveView
      session={screen.session}
      screen={screen}
      draft={draft}
      voice={{ possible: true, listening: false, toggle: nothing }}
      aside={null}
      busy={null}
      notice={null}
      actions={ACTIONS}
      onDraft={setDraft}
    />
  );
}

/** Before a session the previews are the real screen, on a plan or as demo. */
export function LiveScenes({
  surface,
}: {
  surface: keyof typeof LIVE_SCENES | "live-start" | "live-demo";
}) {
  if (surface !== "live-start" && surface !== "live-demo")
    return <Still surface={surface} />;
  const demo = surface === "live-demo";
  return (
    <LiveScreen
      access={{
        demo,
        steps: demo ? 15 : 60,
        minutes: demo ? 4 : 15,
        again: null,
        ownKey: !demo,
      }}
      session={null}
    />
  );
}
