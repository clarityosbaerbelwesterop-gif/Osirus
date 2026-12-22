// Shapes of MCP servers and tools as the interface shows them. No secrets:
// a stored token is reported only as present or absent.

/** Off, allowed but asking before every call, or only reading. */
export type McpToolUse = "off" | "asks" | "reads";

export type McpToolView = {
  id: string;
  name: string;
  description: string;
  parameters: string[];
  enabled: boolean;
  reviewedAt: string | null;
  risk: "high";
  /** The server's description tried to instruct the agent. Shown as a warning. */
  flagged?: boolean;
  /**
   * The person confirmed that this tool only reads: a bot may call it on its
   * own. Ends when the tool is switched off or changes.
   */
  readsOnly: boolean;
  /** The server says the tool only reads (a suggestion, never trusted). */
  serverSaysReads?: boolean;
  /** Which definition this is: a decision counts only for what was seen. */
  seen: string | null;
};

export type McpServerView = {
  id: string;
  name: string;
  /** The server URL with query values masked (they often carry keys). */
  url: string;
  hasToken: boolean;
  /** Belongs to the person who sees it; nobody else in the workspace does. */
  personal: boolean;
  /** Set for a server the person signed in to; "expired": sign in again. */
  signIn: "active" | "expired" | null;
  enabled: boolean;
  status: "unchecked" | "healthy" | "degraded" | "failed";
  serverName: string | null;
  serverVersion: string | null;
  lastCheckedAt: string | null;
  lastOkAt: string | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  toolCount: number;
  enabledToolCount: number;
  lastToolCallAt: string | null;
  tools: McpToolView[];
};

/** A service as its tile shows it. */
export type ServiceTile = {
  id: string;
  name: string;
  description: string;
  /** False while the operator has no app at the service: "Bald verfügbar". */
  ready: boolean;
  /** This person's connection to it. */
  serverId: string | null;
};
