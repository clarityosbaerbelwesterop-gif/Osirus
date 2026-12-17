import { describe, expect, it } from "vitest";
import {
  hubThreads,
  weeklyUsage,
  type HubBot,
  type HubGroup,
} from "@/lib/agents/hub";
import { quotaStatus } from "@/lib/billing/quota";
import { relativeTime } from "@/lib/ui/labels";

const now = new Date("2026-12-15T12:00:00Z");
const ago = (minutes: number) =>
  new Date(+now - minutes * 60_000).toISOString();
const bots: HubBot[] = [
  { id: "c", name: "Cleo", status: "paused", role: null },
  {
    id: "a",
    name: "Ada",
    status: "active",
    role: "Software Engineer",
    last: { role: "user", content: "Prüf den Entwurf", at: ago(5) },
  },
  {
    id: "b",
    name: "Bea",
    status: "active",
    role: "Texter",
    last: { role: "assistant", content: "Fertig", at: ago(120) },
  },
];
const groups: HubGroup[] = [
  {
    id: "g",
    title: "Vertrieb",
    members: [{ id: "b", name: "Bea" }],
    last: null,
    messageCount: 0,
    updatedAt: ago(30),
  },
];
const ids = (query: string) =>
  hubThreads(bots, groups, query).map((row) => row.id);

describe("bot inbox", () => {
  it("sorts conversations together, newest first, with unused bots last", () => {
    expect(ids("")).toEqual(["a", "g", "b", "c"]);
    expect(hubThreads(bots, groups, "")[0].preview).toBe(
      "Du: Prüf den Entwurf",
    );
    expect(hubThreads(bots, groups, "")[2].preview).toBe("Fertig");
  });

  it("matches names, roles, group titles and members, ignoring case and whitespace", () => {
    expect(ids("  aDa  ")).toEqual(["a"]);
    expect(ids("ENGINEER")).toEqual(["a"]);
    expect(ids("vertrieb")).toEqual(["g"]);
    expect(ids("bea")).toEqual(["g", "b"]);
    expect(ids("unbekannt")).toEqual([]);
  });

  it("shows a relative time for recent messages", () => {
    const times = hubThreads(bots, groups, "").map((t) =>
      relativeTime(t.at, +now),
    );
    expect(times).toEqual(["vor 5 Min.", "vor 30 Min.", "vor 2 Std.", null]);
  });

  it("uses only the weekly threshold and never shows a notice to owners", () => {
    const status = quotaStatus({
      plan: "free",
      calls: [{ at: now, costUsd: 0.1 }],
      now,
    });
    const week = status.windows.find((w) => w.window === "weekly")!;
    week.budgetUsd = 100;
    week.spentUsd = 79;
    expect(weeklyUsage(status, false)).toBeNull();
    week.spentUsd = 80;
    expect(weeklyUsage(status, false)).toEqual({
      percent: 80,
      fullAt: week.fullAt.toISOString(),
      upgradeAvailable: true,
    });
    week.spentUsd = 79;
    week.exhausted = true;
    status.upgradeAvailable = false;
    expect(weeklyUsage(status, false)).toMatchObject({
      percent: 100,
      upgradeAvailable: false,
    });
    expect(weeklyUsage(status, true)).toBeNull();
    expect(weeklyUsage(null, false)).toBeNull();
  });
});
