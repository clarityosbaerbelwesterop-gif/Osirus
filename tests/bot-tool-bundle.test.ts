import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createTestDatabase, type TestDatabase } from "./helpers/pglite";

// A bot's card (package 1): the actions of one message wait for one
// decision. Each approved action runs once, with the input as the person
// approved it; nothing they left out runs; a tool that changed since the
// card was made is refused. Postgres is real (PGlite, every migration, RLS);
// the tools are stand-ins that count their calls.

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  calls: [] as Array<{ tool: string; args: unknown }>,
  fingerprint: "fp-1",
}));

vi.mock("server-only", () => ({}));
vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));
vi.mock("../src/lib/connectors/mcp-store", () => ({
  mcpToolsForWorkspace: async () =>
    ["send", "archive"].map((name) => ({
      id: `mcp:mail-1a2b/${name}`,
      title: `mail: ${name}`,
      summary: `${name} a message.`,
      trust: "mcp",
      definitionFingerprint: holder.fingerprint,
      effect: "external",
      risk: "high",
      arms: ["general"],
      inputSchema: z.object({ to: z.string(), text: z.string() }),
      run: async (args: unknown) => {
        holder.calls.push({ tool: name, args });
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { ok: true, receipt: `receipt-${name}` };
      },
    })),
}));

const { decideToolBundle } = await import("../src/lib/agents/bot-tools");
const { createChatSession, saveChatMessage } =
  await import("../src/lib/gateway/threads");

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});

const SEND = {
  id: "0b6f6f2e-8a51-4d39-9a0e-111111111111",
  toolId: "mcp:mail-1a2b/send",
  definitionFingerprint: "fp-1",
  label: "mail: send",
  arguments: { to: "anna@example.com", text: "Dienstag passt." },
  reason: "Anna antworten.",
  status: "pending",
};
const ARCHIVE = {
  id: "0b6f6f2e-8a51-4d39-9a0e-222222222222",
  toolId: "mcp:mail-1a2b/archive",
  definitionFingerprint: "fp-1",
  label: "mail: archive",
  arguments: { to: "archiv", text: "Annas Mail" },
  reason: "Annas Mail ablegen.",
  status: "pending",
};
const BUNDLE_ID = "7c1d3a8e-2f4b-4c6d-8e9f-0a1b2c3d4e5f";

async function pendingCard() {
  holder.fingerprint = "fp-1";
  const identity = await db.seedTenant(
    `card-${Math.random().toString(36).slice(2, 7)}`,
  );
  const sessionId = await createChatSession(identity as never, {
    title: "Bot",
    surface: "bot",
  });
  const saved = await saveChatMessage(identity as never, {
    sessionId,
    role: "assistant",
    content: "2 Aktionen warten auf deine Freigabe.",
    metadata: {
      surface: "ai",
      toolBundle: {
        id: BUNDLE_ID,
        status: "pending",
        steps: [],
        actions: [SEND, ARCHIVE],
      },
    },
  });
  return { identity, sessionId, messageId: saved.id };
}

const approveAll = [
  { id: SEND.id, approve: true },
  { id: ARCHIVE.id, approve: true },
];

describe("deciding a bot's card", () => {
  it("runs each approved action once when two approvals arrive together", async () => {
    // Arrange
    holder.calls = [];
    const card = await pendingCard();
    const decide = () =>
      decideToolBundle(card.identity as never, {
        sessionId: card.sessionId,
        messageId: card.messageId,
        bundleId: BUNDLE_ID,
        decisions: approveAll,
      });

    // Act
    const [first, second] = await Promise.all([decide(), decide()]);
    const again = await decide();

    // Assert
    expect(holder.calls.map((entry) => entry.tool).sort()).toEqual([
      "archive",
      "send",
    ]);
    expect([first?.status, second?.status].sort()).toEqual([
      "running",
      "settled",
    ]);
    expect(again?.status).toBe("settled");
    expect(again?.actions.map((action) => action.status)).toEqual([
      "done",
      "done",
    ]);
    expect(holder.calls).toHaveLength(2);
  });

  it("runs only what the person approved and records the rest as not run", async () => {
    // Arrange
    holder.calls = [];
    const card = await pendingCard();

    // Act
    const settled = await decideToolBundle(card.identity as never, {
      sessionId: card.sessionId,
      messageId: card.messageId,
      bundleId: BUNDLE_ID,
      decisions: [
        { id: SEND.id, approve: false },
        { id: ARCHIVE.id, approve: true },
      ],
    });

    // Assert
    expect(holder.calls.map((entry) => entry.tool)).toEqual(["archive"]);
    expect(settled?.actions.map((action) => action.status)).toEqual([
      "denied",
      "done",
    ]);
  });

  it("is decided only by the person who gave the task", async () => {
    // Arrange
    holder.calls = [];
    const card = await pendingCard();
    await db.raw(
      `update osirus.messages
          set metadata = jsonb_set(metadata, '{toolBundle,askedBy}', to_jsonb($2::text))
        where id = $1`,
      [card.messageId, card.identity.userId],
    );
    const ben = await db.seedTenant("ben");
    await db.raw(
      `insert into osirus.workspace_memberships
         (workspace_id, organization_id, user_id, role)
       values ($1, $2, $3, 'editor')`,
      [card.identity.workspaceId, card.identity.organizationId, ben.userId],
    );
    const decide = (userId: string) =>
      decideToolBundle({ ...card.identity, userId } as never, {
        sessionId: card.sessionId,
        messageId: card.messageId,
        bundleId: BUNDLE_ID,
        decisions: approveAll,
      });

    // Act
    const others = await decide(ben.userId);
    const ranForBen = holder.calls.length;
    const own = await decide(card.identity.userId);

    // Assert
    expect(others?.status).toBe("pending");
    expect(ranForBen).toBe(0);
    expect(own?.status).toBe("settled");
    expect(holder.calls).toHaveLength(2);
  });

  it("treats an action without a decision as not approved", async () => {
    // Arrange
    holder.calls = [];
    const card = await pendingCard();

    // Act
    const settled = await decideToolBundle(card.identity as never, {
      sessionId: card.sessionId,
      messageId: card.messageId,
      bundleId: BUNDLE_ID,
      decisions: [{ id: ARCHIVE.id, approve: true }],
    });

    // Assert
    expect(holder.calls.map((entry) => entry.tool)).toEqual(["archive"]);
    expect(settled?.actions[0]?.status).toBe("denied");
  });

  it("runs the input as the person corrected it", async () => {
    // Arrange
    holder.calls = [];
    const card = await pendingCard();
    const corrected = {
      to: "anna@example.com",
      text: "Mittwoch passt besser.",
    };

    // Act
    const settled = await decideToolBundle(card.identity as never, {
      sessionId: card.sessionId,
      messageId: card.messageId,
      bundleId: BUNDLE_ID,
      decisions: [
        { id: SEND.id, approve: true, arguments: corrected },
        { id: ARCHIVE.id, approve: false },
      ],
    });

    // Assert
    expect(holder.calls).toEqual([{ tool: "send", args: corrected }]);
    expect(settled?.actions[0]?.arguments).toEqual(corrected);
  });

  it("refuses a correction the tool does not accept and runs nothing for it", async () => {
    // Arrange
    holder.calls = [];
    const card = await pendingCard();

    // Act
    const settled = await decideToolBundle(card.identity as never, {
      sessionId: card.sessionId,
      messageId: card.messageId,
      bundleId: BUNDLE_ID,
      decisions: [
        { id: SEND.id, approve: true, arguments: { to: 42 } },
        { id: ARCHIVE.id, approve: false },
      ],
    });

    // Assert
    expect(holder.calls).toEqual([]);
    expect(settled?.actions[0]).toMatchObject({
      status: "failed",
      error: "Die Eingabe passte nicht zum Werkzeug.",
    });
  });

  it("refuses an action whose tool changed since the card was made", async () => {
    // Arrange
    holder.calls = [];
    const card = await pendingCard();
    holder.fingerprint = "fp-2";

    // Act
    const settled = await decideToolBundle(card.identity as never, {
      sessionId: card.sessionId,
      messageId: card.messageId,
      bundleId: BUNDLE_ID,
      decisions: approveAll,
    });

    // Assert
    expect(holder.calls).toEqual([]);
    expect(settled?.actions.map((action) => action.status)).toEqual([
      "failed",
      "failed",
    ]);
    expect(settled?.actions[0]?.error).toContain("geändert");
  });

  it("keeps the tool output on the server and saves the settled card", async () => {
    // Arrange
    holder.calls = [];
    const card = await pendingCard();

    // Act
    await decideToolBundle(card.identity as never, {
      sessionId: card.sessionId,
      messageId: card.messageId,
      bundleId: BUNDLE_ID,
      decisions: approveAll,
    });
    const [row] = await db.raw<{ metadata: Record<string, unknown> }>(
      "select metadata from osirus.messages where id = $1",
      [card.messageId],
    );

    // Assert
    const stored = row!.metadata.toolBundle as {
      status: string;
      actions: Array<{ status: string; result?: string }>;
    };
    expect(stored.status).toBe("settled");
    expect(stored.actions[0]?.result).toContain("receipt-send");
  });

  it("finds no card under another bundle id or in another person's workspace", async () => {
    // Arrange
    holder.calls = [];
    const card = await pendingCard();
    const stranger = await db.seedTenant(
      `stranger-${Math.random().toString(36).slice(2, 7)}`,
    );

    // Act
    const wrongId = await decideToolBundle(card.identity as never, {
      sessionId: card.sessionId,
      messageId: card.messageId,
      bundleId: "7c1d3a8e-2f4b-4c6d-8e9f-ffffffffffff",
      decisions: approveAll,
    });
    const foreign = await decideToolBundle(stranger as never, {
      sessionId: card.sessionId,
      messageId: card.messageId,
      bundleId: BUNDLE_ID,
      decisions: approveAll,
    });

    // Assert
    expect(wrongId).toBeNull();
    expect(foreign).toBeNull();
    expect(holder.calls).toEqual([]);
  });
});
