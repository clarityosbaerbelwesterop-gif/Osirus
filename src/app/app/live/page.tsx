import type { Metadata } from "next";
import { LiveScreen } from "@/components/live/live-screen";
import { ownProviderSpecs } from "@/lib/byok/store";
import { accessOf, currentSession, limitsFor } from "@/lib/live/service";
import { demoAgainAt } from "@/lib/live/store";
import { requireProductSession } from "@/lib/product/session";
import { resolveSandbox } from "@/lib/sandbox";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: { absolute: "Osirus Live" } };

const WHEN = new Intl.DateTimeFormat("de-DE", {
  weekday: "long",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Berlin",
});

export default async function LivePage() {
  const { user, identity } = await requireProductSession();
  const [access, session] = await Promise.all([
    accessOf(user),
    // Still open: the person comes back to it.
    resolveSandbox().then((driver) => currentSession(identity, driver)),
  ]);
  const { demo, steps, minutes } = limitsFor(access);
  const [again, own] = await Promise.all([
    demo && !session ? demoAgainAt(identity) : null,
    demo ? [] : ownProviderSpecs(identity).catch(() => []),
  ]);
  return (
    <LiveScreen
      access={{
        demo,
        steps,
        minutes,
        again: again ? WHEN.format(again) : null,
        ownKey: own.length > 0,
      }}
      session={session}
    />
  );
}
