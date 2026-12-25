import { CircleAlert } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { TEAM_PLAN_LABEL } from "@/lib/billing/team-plans";
import { teamNotice, type TeamView } from "@/lib/teams/types";
import { seatUse } from "@/lib/teams/words";
import { PageFrame } from "../shell/page-frame";

const PAGES = [
  { id: "tasks", href: "/app/team", label: "Aufgaben" },
  { id: "channels", href: "/app/team/channels", label: "Kanäle" },
  { id: "members", href: "/app/team/members", label: "Mitglieder" },
  { id: "plan", href: "/app/team/plan", label: "Plan" },
] as const;

export type TeamPageId = (typeof PAGES)[number]["id"];

/** Every page of a team: its name, its parts, and what keeps it from working. */
export function TeamFrame({
  team,
  current,
  fill,
  children,
}: {
  team: TeamView;
  /** The part this page is; none for a page below one. */
  current?: TeamPageId;
  fill?: boolean;
  children: ReactNode;
}) {
  const notice = teamNotice(team);
  return (
    <PageFrame
      title={team.name}
      fill={fill}
      lede={
        team.plan && team.state === "active"
          ? `${TEAM_PLAN_LABEL[team.plan]} · ${seatUse(team.members, team.seats)}`
          : undefined
      }
    >
      <nav className="filter-tabs" aria-label="Bereiche des Teams">
        {PAGES.map((page) => (
          <Link
            key={page.id}
            href={page.href as Route}
            aria-current={page.id === current ? "page" : undefined}
          >
            {page.label}
          </Link>
        ))}
      </nav>
      <div className="team-page">
        {notice ? (
          <div className="notice notice-warning">
            <CircleAlert size={16} aria-hidden="true" />
            <p>
              {notice}
              {team.me.role === "owner" && current !== "plan" ? (
                <>
                  {" "}
                  <Link href={"/app/team/plan" as Route}>Zum Plan</Link>
                </>
              ) : null}
            </p>
          </div>
        ) : null}
        {children}
      </div>
    </PageFrame>
  );
}
