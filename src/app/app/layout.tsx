import { cookies, headers } from "next/headers";
import { Suspense, type ReactNode } from "react";
import { redirect } from "next/navigation";
import { BillingReturn } from "@/components/billing/billing-return";
import { AppShell } from "@/components/shell/app-shell";
import { ensureOsirusUser } from "@/lib/auth/bootstrap";
import { consentIsCurrent } from "@/lib/legal/store";
import { RuntimeRepository } from "@/lib/runtime/repository";
import { tourSeen } from "@/lib/product/onboarding";
import { carry, wayOn } from "@/lib/product/way-on";
import { loadAuthUser, requireProductSession } from "@/lib/product/session";
import { isOrganizationAdmin, shellCounts } from "@/lib/product/shell";
import {
  parseSidebar,
  parseTheme,
  SIDEBAR_COOKIE,
  THEME_COOKIE,
} from "@/lib/ui/preferences";

export const dynamic = "force-dynamic";

export const metadata = {
  robots: { index: false, follow: false },
};

export default async function ProductLayout({
  children,
}: {
  children: ReactNode;
}) {
  // Email sign-in and the GitHub button both return to /app. The button does
  // not record consent. A workspace is created only after the current AGB,
  // and privacy versions and the age confirmation are stored. The OAuth request itself is unchanged.
  const authUser = await loadAuthUser();
  if (!authUser) redirect("/auth/sign-in");
  const [, consented, sent] = await Promise.all([
    ensureOsirusUser(authUser),
    consentIsCurrent(authUser.id),
    headers(),
  ]);
  const way = wayOn(new URLSearchParams(sent.get("x-osirus-search") ?? ""));
  if (!consented) redirect(carry("/consent", way));
  const { user, identity } = await requireProductSession();
  const repository = new RuntimeRepository(identity.userId);
  const [sessions, counts, isAdmin, jar, seen] = await Promise.all([
    repository.listWorkspaceSessions(identity.workspaceId),
    shellCounts(identity),
    isOrganizationAdmin(identity),
    cookies(),
    // A failed read must not lock the app behind the tour: treat it as seen.
    tourSeen(identity.userId).catch(() => true),
  ]);
  return (
    <AppShell
      data={{
        user: { name: user.name, email: user.email },
        workspaceName: identity.workspaceName,
        sessions,
        counts,
        isAdmin,
        sidebar: parseSidebar(jar.get(SIDEBAR_COOKIE)?.value),
        theme: parseTheme(jar.get(THEME_COOKIE)?.value),
        // Someone on the way to a plan or a team is not held up by the tour;
        // it opens on their next visit.
        tour: { open: !seen && !way },
      }}
    >
      <Suspense fallback={null}>
        <BillingReturn />
      </Suspense>
      {children}
    </AppShell>
  );
}
