// Product surfaces. A thread belongs to one of them. Coding is the
// only surface that may carry a repository grant on the run.

import { isPlaceholderModelId } from "@/config/recommendations";
import { catalogModel, isRetiredProductModel } from "@/lib/models/catalog";
import { DEMO_REPOSITORY } from "../coding/demo-project";

export const SESSION_SURFACES = [
  "ai",
  "agent",
  "bot",
  "coding",
  "work",
] as const;

export type SessionSurface = (typeof SESSION_SURFACES)[number];

export const EFFORTS = ["leicht", "mittel", "hoch", "super", "ultra"] as const;

export type EffortId = (typeof EFFORTS)[number];

export const EFFORT_LABEL: Record<EffortId, string> = {
  leicht: "Leicht",
  mittel: "Mittel",
  hoch: "Hoch",
  super: "Super",
  ultra: "Ultra",
};

export function parseSessionSurface(value: unknown): SessionSurface | null {
  return SESSION_SURFACES.includes(value as SessionSurface)
    ? (value as SessionSurface)
    : null;
}

/** A catalog id the product may store. Retired names and placeholders are not. */
export function parseProductModel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  if (!id || isRetiredProductModel(id) || isPlaceholderModelId(id)) return null;
  return catalogModel(id)?.online ? id : null;
}

export function parseEffort(value: unknown): EffortId | null {
  return value === "leicht" ||
    value === "mittel" ||
    value === "hoch" ||
    value === "super" ||
    value === "ultra"
    ? value
    : null;
}

/** How many motion marks an in-progress coding run draws. Not a percent. */
export function effortScale(effort: EffortId) {
  return EFFORTS.indexOf(effort) + 1;
}

export type CodingGrantTarget = {
  repository: string;
  branch: string;
  effort: EffortId;
  /** True only when the person chose the level. A suggestion is not a choice. */
  effortChosen: boolean;
  /** Catalog id when one was stored. Absent for older rows and for runs without a pin. */
  model: string | null;
};

/**
 * The coding grant rides only on a run whose surface is coding and whose
 * selection names a repository and a branch. Any other input, including an
 * agent or chat run, is not allowed to read that grant.
 */
export function codingGrantFromRunInput(
  input: unknown,
): CodingGrantTarget | null {
  if (!input || typeof input !== "object") return null;
  const row = input as { surface?: unknown; coding?: unknown };
  if (row.surface !== "coding" || !row.coding || typeof row.coding !== "object")
    return null;
  const coding = row.coding as Record<string, unknown>;
  const repository =
    typeof coding.repository === "string" ? coding.repository : "";
  const branch = typeof coding.branch === "string" ? coding.branch : "";
  const effort = parseEffort(coding.effort);
  if (!/^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(repository)) return null;
  if (!branch || branch.startsWith("-") || branch.includes("..")) return null;
  if (!effort) return null;
  return {
    repository,
    branch,
    effort,
    model: parseProductModel(coding.model),
    effortChosen: coding.effortChosen === true,
  };
}

/**
 * A Code run on the demo project (coding/demo-project.ts): no GitHub, no
 * grant. Never a CodingGrantTarget, so no GitHub token or tool is ever
 * reached for it; the coding arm builds the repository from the demo files.
 */
export function codingDemoFromRunInput(
  input: unknown,
): CodingGrantTarget | null {
  if (!input || typeof input !== "object") return null;
  const row = input as { surface?: unknown; coding?: unknown };
  if (row.surface !== "coding" || !row.coding || typeof row.coding !== "object")
    return null;
  const coding = row.coding as Record<string, unknown>;
  if (coding.repository !== DEMO_REPOSITORY) return null;
  const effort = parseEffort(coding.effort);
  if (!effort) return null;
  return {
    repository: DEMO_REPOSITORY,
    branch: "main",
    effort,
    model: parseProductModel(coding.model),
    effortChosen: coding.effortChosen === true,
  };
}

export function surfacePath(surface: SessionSurface) {
  switch (surface) {
    case "agent":
      return "/app/agent";
    case "bot":
      return "/app";
    case "coding":
      return "/app/coding";
    case "work":
      return "/app/agent";
    default:
      return "/app";
  }
}

/** Where a listed conversation opens: a bot's thread in that bot's room. */
export function sessionHref(session: {
  id: string;
  surface?: SessionSurface | null;
  botId?: string | null;
}) {
  if (session.surface === "bot" && session.botId)
    return `/app/agents/${session.botId}?session=${session.id}`;
  return `${surfacePath(session.surface ?? "ai")}?session=${session.id}`;
}

/**
 * Conversations beside one surface. A coding thread is not a chat thread.
 * A row with no surface is an old chat, not an agent or coding thread.
 */
export function sessionsForSurface<T extends { surface?: string | null }>(
  sessions: readonly T[],
  surface: SessionSurface | null,
): T[] {
  const wanted = surface ?? "ai";
  return sessions.filter((item) => (item.surface || "ai") === wanted);
}

/**
 * The product areas in the navigation and the thread surfaces each lists.
 * Past agent tasks (the Rouge Agent left the product on 2026-11-30) are in
 * the history, not beside an area.
 */
export const NAV_AREAS = {
  agents: ["ai", "bot"],
  code: ["coding"],
} as const satisfies Record<string, readonly SessionSurface[]>;

export type NavArea = keyof typeof NAV_AREAS;

export function navAreaForPath(pathname: string): NavArea | null {
  if (pathname === "/app" || pathname.startsWith("/app/bots")) return "agents";
  if (pathname.startsWith("/app/coding")) return "code";
  return null;
}

/** Conversations listed beside one area; no area lists the chats. */
export function sessionsForArea<T extends { surface?: string | null }>(
  sessions: readonly T[],
  area: NavArea | null,
): T[] {
  const wanted: readonly string[] = NAV_AREAS[area ?? "agents"];
  return sessions.filter((item) => wanted.includes(item.surface || "ai"));
}

/** Switching Chat to Coding must not keep the previous line in the composer. */
export function draftAfterSurfaceChange(
  previous: SessionSurface | null,
  next: SessionSurface,
  draft: string,
) {
  if (previous !== next) return "";
  return draft;
}
