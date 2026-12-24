"use client";

import { Tooltip } from "@base-ui/react/tooltip";
import dynamic from "next/dynamic";
import type { ReactNode } from "react";
import { completeTour } from "@/app/app/actions";
import { firstName } from "@/lib/ui/names";
import { SidebarContent, Sidebar } from "../sidebar/sidebar";
import { Sheet } from "../ui/sheet";
import { ShellProvider, useShell, type ShellData } from "./shell-context";

const OnboardingTour = dynamic(() =>
  import("./onboarding-tour").then((m) => m.OnboardingTour),
);

function MobileNav() {
  const shell = useShell();
  return (
    <Sheet
      open={shell.navOpen}
      onOpenChange={shell.setNavOpen}
      side="left"
      title="Navigation"
    >
      <SidebarContent onNavigate={() => shell.setNavOpen(false)} />
    </Sheet>
  );
}

function Frame({ children }: { children: ReactNode }) {
  const shell = useShell();
  return (
    <div className="app" data-sidebar={shell.sidebar}>
      <a className="skip-link" href="#main">
        Zum Inhalt springen
      </a>
      <Sidebar />
      <MobileNav />
      <div className="app-main" id="main" tabIndex={-1}>
        {children}
      </div>
    </div>
  );
}

/**
 * The product frame: a collapsible sidebar on wide screens, a navigation
 * drawer on narrow ones, and the page in the main region.
 */
export function AppShell({
  data,
  children,
}: {
  data: ShellData;
  children: ReactNode;
}) {
  return (
    <ShellProvider data={data}>
      <Tooltip.Provider delay={400}>
        <Frame>{children}</Frame>
        {data.tour ? (
          <OnboardingTour
            initialOpen={data.tour.open}
            name={firstName(data.user.name) || null}
            onDone={completeTour}
          />
        ) : null}
      </Tooltip.Provider>
    </ShellProvider>
  );
}
