import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";

vi.mock("../src/lib/gateway/answer", () => ({ botAnswer: vi.fn() }));
vi.mock("../src/lib/product/notifications", () => ({ notify: vi.fn() }));
const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));

vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));

import { createChatSession, saveChatMessage } from "../src/lib/gateway/threads";
import {
  createAgent,
  listAgents,
  listBotLastMessages,
} from "../src/lib/agents/store";
import { openWorkRun } from "../src/lib/work/store";
import { recommendWork } from "../src/lib/work/recommend";
import { applyWorkSelection } from "../src/lib/work/selection";

let db: TestDatabase;
let alice: TestIdentity;
let bob: TestIdentity;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
  alice = await db.seedTenant("Alice");
  bob = await db.seedTenant("Bob");
}, 120000);

afterAll(async () => {
  await db.close();
});

describe("work and agents tenant isolation", () => {
  it("does not let one workspace read another's agents", async () => {
    const created = await createAgent({
      identity: {
        userId: alice.userId,
        organizationId: alice.organizationId,
        workspaceId: alice.workspaceId,
        workspaceName: alice.workspaceName,
      },
      name: "Ada",
      systemPrompt: "kurz",
      modelId: "glm-5.3-flash",
    });
    expect(created?.model_id).toBe("glm-5.3-flash");
    const visible = await listAgents({
      userId: bob.userId,
      organizationId: bob.organizationId,
      workspaceId: bob.workspaceId,
      workspaceName: bob.workspaceName,
    });
    expect(visible).toEqual([]);
    const stolen = await db.queryAs<{ id: string }>(
      bob.userId,
      "select id from osirus.agents where name = 'Ada'",
    );
    expect(stolen).toEqual([]);
  });

  it("shows each bot's latest personal message across open bot threads only", async () => {
    const post = async (
      botId: string,
      content: string,
      surface: "ai" | "bot" = "bot",
    ) => {
      const sessionId = await createChatSession(alice, {
        title: content,
        surface,
      });
      const saved = await saveChatMessage(alice, {
        sessionId,
        role: "user",
        content,
        metadata: { botId },
      });
      return { sessionId, saved };
    };
    await post("a", "first");
    const { saved } = await post("a", "second");
    await post("b", "third");
    await post("a", "elsewhere", "ai");
    const archived = await post("a", "archived");
    await db.raw(
      "update osirus.sessions set archived_at = now() where id = $1",
      [archived.sessionId],
    );
    const other = await post("a", "private");
    await db.raw("update osirus.sessions set created_by = $1 where id = $2", [
      bob.userId,
      other.sessionId,
    ]);
    const last = await listBotLastMessages(alice);
    expect(last.size).toBe(2);
    expect(last.get("a")).toEqual({
      role: "user",
      content: "second",
      at: saved.createdAt,
    });
    expect(last.get("b")?.content).toBe("third");
    expect((await listBotLastMessages(bob)).size).toBe(0);
  });

  it("stores a work run with a distinct reviewer and no model call", async () => {
    const recommendation = recommendWork("Was ist 2+2?");
    const applied = applyWorkSelection({
      recommendation,
      allowedModelIds: null,
    });
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const opened = await openWorkRun({
      identity: {
        userId: alice.userId,
        organizationId: alice.organizationId,
        workspaceId: alice.workspaceId,
        workspaceName: alice.workspaceName,
      },
      prompt: "Was ist 2+2?",
      recommendation,
      selection: applied.selection,
    });
    const [row] = await db.queryAs<{
      exec_model: string;
      reviewer_model: string;
    }>(
      alice.userId,
      "select exec_model, reviewer_model from osirus.runs where id = $1::uuid",
      [opened.runId],
    );
    expect(row?.exec_model).not.toBe(row?.reviewer_model);
    const calls = await db.queryAs<{ id: string }>(
      alice.userId,
      "select id from osirus.model_calls where run_id = $1::uuid",
      [opened.runId],
    );
    expect(calls).toEqual([]);
    const hidden = await db.queryAs<{ id: string }>(
      bob.userId,
      "select id from osirus.runs where id = $1::uuid",
      [opened.runId],
    );
    expect(hidden).toEqual([]);
  });
});

it("isolates notes and handoffs, prevents duplicate work and keeps an interrupted draft", async () => {
  const { botNote, saveNote, projects, enqueue } =
    await import("../src/lib/agents/projects");
  const bot = await createAgent({
    identity: alice,
    name: "Projekt",
    systemPrompt: "Test",
    modelId: "auto",
  });
  await saveNote(alice, bot.id, "Montags");
  expect(await botNote(alice, bot.id)).toBe("Montags");
  expect(await botNote(bob, bot.id)).toBe("");
  const task = { goal: "Notiz", folder: "Start", id: crypto.randomUUID() };
  expect(await enqueue(alice, bot.id, task)).toBe(true);
  expect(await enqueue(alice, bot.id, task)).toBe(false);
  expect(await projects(bob)).toEqual([]);
  await db.queryAs(
    alice.userId,
    "update osirus.bot_documents set result='Text',state='review',created_at=now()-interval '8 minutes' where id=$1",
    [task.id],
  );
  expect((await projects(alice))[0]).toMatchObject({
    result: "Text",
    state: "unchecked",
  });
  const other = await createAgent({
    identity: alice,
    name: "Redaktion",
    systemPrompt: "Test",
    modelId: "auto",
  });
  const next = crypto.randomUUID();
  expect(
    await enqueue(alice, other.id, { ...task, id: next, sourceId: task.id }),
  ).toBe(true);
  const { botAnswer } = await import("../src/lib/gateway/answer");
  const { workOnDocument } = await import("../src/lib/agents/projects");
  vi.mocked(botAnswer)
    .mockResolvedValueOnce({ text: "Fassung", modelName: "test" })
    .mockResolvedValueOnce({ text: "Prüfung", modelName: "test" });
  await workOnDocument(alice, next, { email: null });
  expect(vi.mocked(botAnswer).mock.calls[0]?.[0].content).toContain(
    '"vorlage":"Text"',
  );
  expect(vi.mocked(botAnswer).mock.calls[0]?.[0].content).not.toContain(
    "Montags",
  );
  expect((await projects(alice))[0]).toMatchObject({
    state: "done",
    result: "Fassung",
    review: "Prüfung",
    agent_id: other.id,
  });
  await workOnDocument(alice, next, { email: null });
  expect(botAnswer).toHaveBeenCalledTimes(2);
});

vi.mock("../src/lib/product/session", () => ({
  loadProductSession: async () => ({ identity: alice, user: { email: null } }),
}));
vi.mock("../src/lib/sandbox", () => ({
  resolveSandbox: async () => ({
    reattach: async () => null,
    remove: async () => true,
  }),
}));
vi.mock("../src/lib/security/rate-limit", () => ({
  enforceRateLimit: async () => undefined,
}));

it("requires confirmation, swaps two archives and expires checkpoints independently of later work", async () => {
  const { POST } =
    await import("../src/app/api/agents/[agentId]/projects/route");
  const { databaseComputerFiles } =
    await import("../src/lib/agents/bot-computer-files");
  const bot = await createAgent({
    identity: alice,
    name: "Dateien",
    systemPrompt: "Test",
    modelId: "auto",
  });
  const files = databaseComputerFiles(alice, bot.id);
  const write = (action: string, confirm?: boolean) =>
    POST(
      new Request("https://example.org/api", {
        method: "POST",
        headers: {
          origin: "https://example.org",
          "content-type": "application/json",
        },
        body: JSON.stringify({ action, confirm }),
      }),
      { params: Promise.resolve({ agentId: bot.id }) },
    );
  expect((await write("checkpoint")).status).toBe(409);
  expect(await files.save("YWJj")).toBe(true);
  expect((await write("checkpoint")).status).toBe(200);
  expect(await files.save("eA==")).toBe(true);
  expect((await write("restore")).status).toBe(400);
  expect(await files.load()).toBe("eA==");
  expect((await write("restore", true)).status).toBe(200);
  expect(await files.load()).toBe("YWJj");
  expect((await write("restore", true)).status).toBe(200);
  expect(await files.load()).toBe("eA==");
  await db.queryAs(
    alice.userId,
    "update osirus.bot_computer_files set checkpoint_at=now()-interval '8 days' where agent_id=$1",
    [bot.id],
  );
  expect((await write("restore", true)).status).toBe(409);
  expect(await files.save("ZGVm")).toBe(true);
  const [row] = await db.queryAs<{ empty: boolean }>(
    alice.userId,
    "select checkpoint is null as empty from osirus.bot_computer_files where agent_id=$1",
    [bot.id],
  );
  expect(row?.empty).toBe(true);
});
