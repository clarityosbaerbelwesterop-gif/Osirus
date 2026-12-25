import "server-only";
import type { ProductIdentity } from "@/lib/auth/bootstrap";
import { ownText } from "./goal";
import { listCloudAgentFiles, listMessages, loadCloudAgent } from "./store";
import type { CloudAgentDetail } from "./types";

/** Everything the page of one agent shows, or null when it is not theirs. */
export async function cloudAgentDetail(
  identity: ProductIdentity,
  cloudAgentId: string,
): Promise<CloudAgentDetail | null> {
  const agent = await loadCloudAgent(identity, cloudAgentId);
  if (!agent) return null;
  const [messages, kept] = await Promise.all([
    agent.sessionId ? listMessages(identity, agent.sessionId) : [],
    listCloudAgentFiles(identity, cloudAgentId),
  ]);
  const { settings, requestId, botSessionId, pullRequestBranch, ...item } =
    agent;
  // For the server alone.
  void requestId;
  void botSessionId;
  void pullRequestBranch;
  return {
    ...item,
    ...settings,
    messages: messages.map((message) =>
      message.role === "user"
        ? { ...message, content: ownText(message.content, agent) }
        : message,
    ),
    files: kept.files,
    filesUntil: kept.until,
    problem:
      agent.status === "failed" && !agent.runId
        ? "Der Start hat nicht geklappt, gearbeitet wurde noch nichts. Versuch es noch einmal."
        : null,
  };
}
