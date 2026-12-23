import type { QuotaStatus } from "../billing/quota";
import { displayBotName } from "./bot-name";
import type { GroupChatSummary } from "./store";

export type HubBot = {
  id: string;
  name: string;
  status: "active" | "paused";
  role: string | null;
  tier?: "top" | "balanced" | "fast";
  createdAt?: string;
  last?: { role: "user" | "assistant"; content: string; at: string };
  /** The bot wrote first and the person has not seen it; its thread. */
  unread?: { sessionId: string | null };
};

export type HubGroup = GroupChatSummary;
export type HubUsage = {
  percent: number;
  fullAt: string;
  upgradeAvailable: boolean;
};

export function weeklyUsage(
  status: QuotaStatus | null,
  owner: boolean,
): HubUsage | null {
  if (owner || !status) return null;
  const week = status.windows.find((w) => w.window === "weekly");
  if (!week) return null;
  const ratio = week.budgetUsd > 0 ? week.spentUsd / week.budgetUsd : 0;
  if (!week.exhausted && ratio < 0.8) return null;
  return {
    percent: week.exhausted ? 100 : Math.min(99, Math.round(ratio * 100)),
    fullAt: week.fullAt.toISOString(),
    upgradeAvailable: status.upgradeAvailable,
  };
}

export function hubThreads(bots: HubBot[], groups: HubGroup[], query: string) {
  const names = new Map(bots.map((bot) => [bot.id, displayBotName(bot.name)]));
  const term = query.trim().toLocaleLowerCase("de");
  const matches = (label: string) =>
    label.toLocaleLowerCase("de").includes(term);
  const individual = bots
    .map((bot) => ({
      id: bot.id,
      bot,
      name: displayBotName(bot.name),
      role: bot.role ?? "Eigene Rolle",
      at: bot.last?.at ?? bot.createdAt,
      preview: bot.last
        ? (bot.last.role === "user" ? "Du: " : "") + bot.last.content
        : "Noch keine Nachrichten",
    }))
    .filter((row) => matches(row.name) || matches(row.role));
  const shared = groups
    .map((group) => {
      const members = group.members.map(
        (member) => names.get(member.id) ?? displayBotName(member.name),
      );
      const author =
        group.last?.role === "user"
          ? "Du"
          : (names.get(group.last?.agentId ?? "") ?? "Bot");
      return {
        id: group.id,
        group,
        name: group.title,
        role: members.join(", ") || "Gruppe",
        at: group.updatedAt,
        preview: group.last
          ? `${author}: ${group.last.content}`
          : "Noch keine Nachrichten",
      };
    })
    .filter((row) => matches(row.name) || matches(row.role));
  const time = (value?: string) => (value ? Date.parse(value) || 0 : 0);
  return [...individual, ...shared].sort((a, b) => time(b.at) - time(a.at));
}
