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
    ["send", "archive", "hand-over"].map((name) => ({
      // What it begins goes on after the answer.
      goesOn: name === "hand-over",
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

const tools = await import("../src/lib/agents/bot-tools");
const { undoToolBundle } = tools;
/** Without the seconds to take it back, unless a test is about them. */
const decideToolBundle = (
  ...[identity, input, holdMs = 0]: Parameters<typeof tools.decideToolBundle>
) => tools.decideToolBundle(identity, input, holdMs);
const { createChatSession, loadChatThread, saveChatMessage } =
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

  it("begins what goes on by itself first, the others in the order planned", async () => {
    // Arrange: planned last
    holder.calls = [];
    const card = await pendingCard();
    const handOver = {
      ...SEND,
      id: "0b6f6f2e-8a51-4d39-9a0e-333333333333",
      toolId: "mcp:mail-1a2b/hand-over",
      label: "mail: hand-over",
    };
    await db.raw(
      `update osirus.messages
          set metadata = jsonb_set(metadata, '{toolBundle,actions}', $2::jsonb)
        where id = $1`,
      [card.messageId, JSON.stringify([SEND, ARCHIVE, handOver])],
    );

    // Act
    const settled = await decideToolBundle(card.identity as never, {
      sessionId: card.sessionId,
      messageId: card.messageId,
      bundleId: BUNDLE_ID,
      decisions: [...approveAll, { id: handOver.id, approve: true }],
    });

    // Assert: the card keeps its own order
    expect(holder.calls.map((entry) => entry.tool)).toEqual([
      "hand-over",
      "send",
      "archive",
    ]);
    expect(settled?.actions.map((action) => action.label)).toEqual([
      "mail: send",
      "mail: archive",
      "mail: hand-over",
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

  it("never falls back to the first version when a correction is long", async () => {
    // Arrange: one that is long, and one beyond what a card may carry
    const correct = async (length: number) => {
      holder.calls = [];
      const card = await pendingCard();
      const settled = await decideToolBundle(card.identity as never, {
        sessionId: card.sessionId,
        messageId: card.messageId,
        bundleId: BUNDLE_ID,
        decisions: [
          {
            id: SEND.id,
            approve: true,
            arguments: { to: "anna@example.com", text: "x".repeat(length) },
          },
        ],
      });
      return settled!.actions[0]!;
    };

    // Act + Assert
    expect((await correct(20_000)).status).toBe("done");
    expect(holder.calls).toMatchObject([
      { args: { text: "x".repeat(20_000) } },
    ]);
    expect(await correct(30_000)).toMatchObject({
      status: "failed",
      error: "Deine Änderung ist zu lang. Es ist nichts ausgeführt worden.",
    });
    expect(holder.calls).toEqual([]);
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

describe("taking an approval back", () => {
  const settle = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
  const target = (card: { sessionId: string; messageId: string }) => ({
    sessionId: card.sessionId,
    messageId: card.messageId,
    bundleId: BUNDLE_ID,
  });
  const stored = async (messageId: string) =>
    (
      await db.querySystem<{ bundle: Record<string, unknown> }>(
        `select metadata->'toolBundle' as bundle from osirus.messages where id = $1::uuid`,
        [messageId],
      )
    )[0]!.bundle;
  /** Waits until the approval is held, so the undo cannot come too early. */
  const held = async (messageId: string) => {
    while ((await stored(messageId)).status !== "held") await settle(5);
  };

  it("runs nothing when the person takes it back in time, and the card waits as before", async () => {
    // Arrange
    holder.calls = [];
    const card = await pendingCard();
    const before = await stored(card.messageId);
    const approval = decideToolBundle(
      card.identity as never,
      { ...target(card), decisions: approveAll },
      400,
    );
    await held(card.messageId);

    // Act
    const undone = await undoToolBundle(card.identity as never, target(card));
    const answer = await approval;

    // Assert
    expect(undone?.status).toBe("pending");
    expect(answer?.status).toBe("pending");
    expect(holder.calls).toEqual([]);
    expect(await stored(card.messageId)).toEqual(before);
  });

  it("runs only the second approval after the first one was taken back", async () => {
    // Arrange
    holder.calls = [];
    const card = await pendingCard();
    const first = decideToolBundle(
      card.identity as never,
      { ...target(card), decisions: approveAll },
      300,
    );
    await held(card.messageId);
    await undoToolBundle(card.identity as never, target(card));

    // Act: decided again while the first request still sleeps.
    const second = decideToolBundle(
      card.identity as never,
      {
        ...target(card),
        decisions: [{ id: ARCHIVE.id, approve: true }],
      },
      600,
    );
    await first;
    const callsAfterFirst = [...holder.calls];
    const settled = await second;

    // Assert
    expect(callsAfterFirst).toEqual([]);
    expect(holder.calls.map((entry) => entry.tool)).toEqual(["archive"]);
    expect(settled?.actions.map((action) => action.status)).toEqual([
      "denied",
      "done",
    ]);
  });

  it("changes nothing once the actions have run", async () => {
    // Arrange
    const card = await pendingCard();
    await decideToolBundle(card.identity as never, {
      ...target(card),
      decisions: approveAll,
    });

    // Act
    const late = await undoToolBundle(card.identity as never, target(card));

    // Assert
    expect(late?.status).toBe("settled");
    expect(late?.actions.map((action) => action.status)).toEqual([
      "done",
      "done",
    ]);
  });

  it("refuses the undo of somebody else and of another card", async () => {
    // Arrange
    const card = await pendingCard();
    const stranger = await db.seedTenant("undo-stranger");
    const approval = decideToolBundle(
      card.identity as never,
      { ...target(card), decisions: approveAll },
      300,
    );
    await held(card.messageId);

    // Act
    const foreign = await undoToolBundle(stranger as never, target(card));
    const wrongCard = await undoToolBundle(card.identity as never, {
      ...target(card),
      bundleId: SEND.id,
    });

    // Assert
    expect(foreign).toBeNull();
    expect(wrongCard).toBeNull();
    expect((await approval)?.status).toBe("settled");
  });

  it("asks again when the request was cut off while the approval was held", async () => {
    // Arrange: held, and long past its end without having run.
    holder.calls = [];
    const card = await pendingCard();
    await db.querySystem(
      `update osirus.messages
          set metadata = jsonb_set(metadata, '{toolBundle}', metadata->'toolBundle' || $2::jsonb)
        where id = $1::uuid`,
      [
        card.messageId,
        JSON.stringify({
          status: "held",
          hold: {
            id: "0b6f6f2e-8a51-4d39-9a0e-333333333333",
            until: new Date(Date.now() - 60_000).toISOString(),
          },
        }),
      ],
    );

    // Act
    const shown = (
      await loadChatThread(card.identity as never, card.sessionId)
    )?.messages.at(-1)?.toolBundle;
    const settled = await decideToolBundle(card.identity as never, {
      ...target(card),
      decisions: approveAll,
    });

    // Assert
    expect(shown?.status).toBe("pending");
    expect(settled?.status).toBe("settled");
    expect(settled).not.toHaveProperty("hold");
    expect(holder.calls.map((entry) => entry.tool)).toEqual([
      "send",
      "archive",
    ]);
  });

  it("discards a card at once", async () => {
    // Arrange
    const card = await pendingCard();
    const started = Date.now();

    // Act
    const settled = await decideToolBundle(
      card.identity as never,
      { ...target(card), decisions: [] },
      10_000,
    );

    // Assert
    expect(settled?.status).toBe("settled");
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
