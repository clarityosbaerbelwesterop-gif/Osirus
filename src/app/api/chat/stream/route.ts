import { streamBot } from "@/lib/gateway/bot-request";
import { keepAlive } from "@/lib/runtime/sse";
import { z } from "zod";
import { quotaMessageDe, serializeQuota } from "@/lib/billing/quota";
import { botRecollectionTurns, getAgent } from "@/lib/agents/store";
import { recollectionPrompt } from "@/lib/agents/recollection";
import { MEMORY_LIMITS } from "@/lib/agents/memories";
import { learnFrom, recall } from "@/lib/agents/memory-store";
import {
  autoRuns,
  botToolCatalog,
  loadToolBundle,
  loadToolRequest,
  newToolBundle,
  prepareActions,
  runBotTool,
  toolMaterial,
} from "@/lib/agents/bot-tools";
import { planBotWork, toolPlanWorthwhile } from "@/lib/agents/bot-tool-call";
import {
  WORK_LIMITS,
  bundleSummary,
  publicToolBundle,
  publicToolStep,
  toolErrorText,
  workMaterial,
  type BotToolStep,
  type PlannedCall,
} from "@/lib/agents/bot-tool-plan";
import { runWorkLoop } from "@/lib/agents/bot-work-loop";
import {
  offeredCloudAgent,
  planningMessage,
} from "@/lib/cloud-agents/for-bots";
import { isSmallTalk } from "@/lib/runtime/small-talk";
import {
  computerMaterial,
  computerFallback,
  computerWorthwhile,
  publicArtifact,
  publicStep,
  type ComputerStep,
} from "@/lib/agents/bot-computer-plan";
import { sandboxErrorSummary } from "@/lib/sandbox/error-summary";
import { after } from "next/server";
import { repositoryMaterial } from "@/lib/gateway/repo-material";
import { modelAccessFor, modelAllowed } from "@/lib/gateway/access";
import {
  answerCacheKey,
  cachedAnswer,
  sharedAnswerKey,
  storeAnswer,
} from "@/lib/gateway/cache";
import {
  loadStoredAnswer,
  storeAnswerDurably,
} from "@/lib/gateway/answer-store";
import {
  cacheFriendlyMessages,
  type TurnContext,
} from "@/lib/gateway/prompt-cache";
import { isSharedAnswerPrompt } from "@/lib/product/sample-prompts";
import type { ProductIdentity } from "@/lib/auth/bootstrap";
import { onlyOwnKeysLeft, ownKeysOf } from "@/lib/byok/carry-on";
import { withOwnProviders } from "@/lib/gateway/providers";
import {
  hideModel,
  listGatewayModels,
  coolingDown,
  modelPenalty,
  noteModelResult,
  verifiedBackup,
  verifiedLead,
  type GatewayModel,
} from "@/lib/gateway/models";
import {
  botTierFor,
  planTier,
  botWantsCoding,
  candidatesFor,
  classifyDifficulty,
  FALLBACK_CODES,
  higherTier,
  failsWholeService,
  tierOf,
  wantsReasoning,
} from "@/lib/gateway/routing";
import { CHAT_LIMITS } from "@/lib/gateway/chat-limits";
import { chatErrorMessage, chatSystemPrompt } from "@/lib/gateway/prompt";
import { estimateTokens, recordGatewayCall } from "@/lib/gateway/usage";
import {
  streamGateway,
  type GatewayMessage,
  type GatewayUsage,
} from "@/lib/gateway/stream";
import {
  chatContext,
  chatSession,
  chatStopRequested,
  clearChatStop,
  createChatSession,
  saveChatMessage,
  watchChatStop,
} from "@/lib/gateway/threads";
import {
  fileMaterial,
  materialPrompt,
  citedSources,
  webMaterial,
} from "@/lib/gateway/material";
import { loadProductSession } from "@/lib/product/session";
import { hasSameOrigin, readJsonBody } from "@/lib/security/request";
import {
  enforceRateLimit,
  RateLimitError,
  RateLimitUnavailableError,
} from "@/lib/security/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/** How long all attempts of one answer together may wait for the first word. */
const FIRST_TOKEN_BUDGET_MS = 60_000;

// No model field: outside Code, Osirus picks the model (routing.ts).
const schema = z.object({
  computerInternet: z.boolean().default(false),
  sessionId: z.string().uuid().nullable().optional(),
  message: z.string().trim().min(1).max(32_000),
  botId: z.string().uuid().nullable().optional(),
  regenerate: z.boolean().optional().default(false),
  /** Search the web for this message (links in it are always read). */
  web: z.boolean().optional().default(false),
  /** Files uploaded for this message (POST /api/attachments). */
  attachmentIds: z.array(z.string().uuid()).max(8).optional().default([]),
  /** A bot's decided tool request whose result this answer uses. */
  toolMessageId: z.string().uuid().nullable().optional(),
});

function json(body: unknown, status: number, headers?: Record<string, string>) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
}

const encoder = new TextEncoder();
const frame = (event: Record<string, unknown>) =>
  encoder.encode(`data: ${JSON.stringify(event)}\n\n`);

function refusalCode(error: unknown) {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  if (error instanceof DOMException && error.name === "AbortError")
    return "cancelled";
  return "provider_error";
}

function retryAfterOf(error: unknown) {
  if (error && typeof error === "object" && "retryAfterMs" in error) {
    const value = (error as { retryAfterMs?: unknown }).retryAfterMs;
    if (typeof value === "number" && value > 0) return value;
  }
  return undefined;
}

export async function POST(request: Request) {
  const requestStarted = Date.now();
  const session = await loadProductSession();
  if (!session) return json({ error: "unauthorized" }, 401);
  if (!hasSameOrigin(request)) return json({ error: "invalid_origin" }, 403);
  if (
    !request.headers
      .get("content-type")
      ?.toLowerCase()
      .startsWith("application/json")
  ) {
    return json({ error: "unsupported_media_type" }, 415);
  }
  const raw = await readJsonBody(request, 96 * 1024);
  if (!raw.ok) {
    return json(
      { error: raw.error },
      raw.error === "payload_too_large" ? 413 : 400,
    );
  }
  const parsed = schema.safeParse(raw.value);
  if (!parsed.success) return json({ error: "invalid_request" }, 400);
  const body = parsed.data;
  const { identity, user } = session;

  try {
    await enforceRateLimit({
      subject: `user:${identity.userId}`,
      route: "chat.stream",
      limit: 30,
    });
  } catch (error) {
    if (error instanceof RateLimitError)
      return json({ error: "rate_limited" }, 429);
    if (error instanceof RateLimitUnavailableError) {
      return json({ error: "service_unavailable" }, 503);
    }
    throw error;
  }

  const [access, listing, bot, existing] = await Promise.all([
    modelAccessFor({
      userId: identity.userId,
      email: user.email,
      emailVerified: user.emailVerified,
    }),
    listGatewayModels(),
    body.botId
      ? getAgent(identity, body.botId).catch(() => null)
      : Promise.resolve(null),
    body.sessionId
      ? chatSession(identity, body.sessionId)
      : Promise.resolve(null),
  ]);

  // Bring your own key (paid plans): the person's own keys answer first,
  // billed by their provider and not counted against the quota. Every model
  // call below (answer, planners, tools) reaches them through
  // withOwnProviders and nothing outside this request ever does. With the
  // plan's budget used up they are all that answers.
  const { own, ownModels } = await ownKeysOf(identity, access);
  const spent = onlyOwnKeysLeft(access);
  if (
    access.quota &&
    !access.quota.allowed &&
    !(spent && ownModels.length > 0)
  ) {
    const noPlan = access.quota.reason === "no_subscription";
    return json(
      {
        error: noPlan ? "subscription_required" : "quota_exhausted",
        message: quotaMessageDe(access.quota),
        quota: serializeQuota(access.quota),
      },
      noPlan ? 402 : 429,
      noPlan
        ? undefined
        : {
            "Retry-After": String(Math.ceil(access.quota.retryAfterMs / 1000)),
          },
    );
  }
  if (body.sessionId && !existing) {
    return json(
      {
        error: "session_not_found",
        message: "Dieser Chat existiert nicht mehr.",
      },
      404,
    );
  }
  if (body.botId && (!bot || bot.status !== "active")) {
    return json(
      {
        error: "bot_unavailable",
        message: "Dieser Bot ist pausiert oder gelöscht.",
      },
      409,
    );
  }

  const allowed = spent
    ? ownModels
    : listing.models.filter((model) => modelAllowed(model, access));
  if (!allowed.length) {
    return json(
      {
        error: "no_models",
        message:
          "Osirus ist gerade nicht erreichbar. Bitte gleich noch einmal versuchen.",
      },
      503,
    );
  }

  return withOwnProviders(own, () =>
    answerChat({
      request,
      requestStarted,
      body,
      identity,
      access,
      bot,
      existing,
      allowed,
      ownModels,
    }),
  );
}

type ChatContext = {
  request: Request;
  requestStarted: number;
  body: z.infer<typeof schema>;
  identity: ProductIdentity;
  access: Awaited<ReturnType<typeof modelAccessFor>>;
  bot: Awaited<ReturnType<typeof getAgent>> | null;
  existing: Awaited<ReturnType<typeof chatSession>> | null;
  allowed: GatewayModel[];
  ownModels: GatewayModel[];
};

async function answerChat({
  request,
  requestStarted,
  body,
  identity,
  access,
  bot,
  existing,
  allowed,
  ownModels,
}: ChatContext) {
  // The answer is the person's whether or not the page stays open: Safari in
  // the background drops the connection, and an answer cut off there was
  // charged and lost (reported 2026-11-25). Everything below runs on `work`,
  // which only the stop button ends (watchChatStop); a dropped connection
  // lets the answer run to its end and be saved for the page's return.
  const work = new AbortController();
  // The web lookup runs while the thread loads; it has its own time budget.
  const webPending = webMaterial({
    message: body.message,
    search: body.web,
    signal: work.signal,
  });
  const history = existing
    ? await chatContext(identity, existing.id, 24)
    : { turns: [], lastModelRef: null };
  const previous = history.lastModelRef
    ? ([...ownModels, ...allowed].find(
        (model) => model.ref === history.lastModelRef,
      ) ?? null)
    : null;
  // A bot answers on one model chosen by what it does; the plain chat on one
  // chosen by how hard the thread is. A thread keeps its model and only moves
  // up a class for a harder follow-up.
  const difficulty = {
    message: body.message,
    historyChars: history.turns.reduce(
      (sum, turn) => sum + turn.content.length,
      0,
    ),
    attachments: body.attachmentIds.length,
  };
  const wanted = bot
    ? botTierFor(bot, difficulty)
    : classifyDifficulty(difficulty).tier;
  // Reading web sources well needs at least the everyday class.
  const asked = body.web ? higherTier(wanted, "balanced") : wanted;
  // Paid plans answer on the top class (owner's decision 2026-12-01): its
  // cost counts against the person's own quota, which the answer and prompt
  // caches stretch. The free plan keeps the class the message needs, among
  // the free models.
  const tier = planTier(
    access.freeOnly,
    previous ? higherTier(tierOf(previous), asked) : asked,
  );
  const thinks = !bot && tier === "top" && wantsReasoning(body.message);
  // The thread's model stays first; then the models the runtime sync measured
  // answering correctly and fast (measured beats ranked), this class's before
  // the others; then the ranking. Four per service at most: a limited or
  // unfunded key skips its service's other models at once, and a UnoRouter
  // free model's own one-a-minute cap leaves its siblings open.
  const candidates: GatewayModel[] = candidatesFor(allowed, tier, {
    coding: bot ? botWantsCoding(bot) : false,
    reasoning: thinks,
    limit: 8,
    perProvider: 4,
    penalty: (ref) => modelPenalty(ref),
    waiting: (ref) => coolingDown(ref),
    lead: [
      ...(previous && tierOf(previous) === tier ? [previous] : []),
      // The person's own keys first (bring your own key), best two of the
      // class.
      ...ownModels.filter((model) => tierOf(model) === tier).slice(0, 2),
      ...verifiedLead(allowed, tier, { reasoning: thinks }),
      ...verifiedBackup(allowed),
    ],
  });

  const sessionId =
    existing?.id ??
    (await createChatSession(identity, {
      title: body.message.replace(/\s+/g, " ").slice(0, 80),
      surface: bot ? "bot" : "ai",
    }));
  await clearChatStop(identity, sessionId).catch(() => undefined);
  const stopWatch = watchChatStop({
    disconnected: request.signal,
    work,
    isStopped: () => chatStopRequested(identity, sessionId),
  });
  // Regenerate answers the last user turn again; the turn itself is not
  // repeated. A decided card's question may be further back: the bot may have
  // written of its own accord since (a routine, a cloud agent that is over).
  const turns = history.turns;
  const lastUser = turns.findLast(
    (turn) =>
      turn.role === "user" &&
      (!body.toolMessageId || turn.content === body.message),
  );
  const reuseTurn = body.regenerate && lastUser?.content === body.message;
  const context = reuseTurn
    ? turns.slice(0, turns.lastIndexOf(lastUser!))
    : turns;
  // Tools for bots: the first round of the work loop is a model call of its
  // own. It runs while the material is gathered instead of after it, and
  // not at all for small talk, so it does not delay every bot answer. "Ok"
  // is not small talk when the bot had asked about a cloud agent.
  const task = planningMessage(turns, body.message);
  const planPending: Promise<{
    catalog: Awaited<ReturnType<typeof botToolCatalog>>;
    first: PlannedCall[];
  } | null> =
    bot &&
    !body.regenerate &&
    !body.toolMessageId &&
    (!isSmallTalk(body.message) || offeredCloudAgent(turns))
      ? botToolCatalog(identity, {
          botId: bot.id,
          sessionId,
          demo: access.freeOnly,
        })
          .then(async (catalog) => ({
            catalog,
            first:
              catalog.length && toolPlanWorthwhile(task, catalog)
                ? await planBotWork({
                    identity,
                    sessionId,
                    models: candidates,
                    botName: bot.name,
                    message: task,
                    catalog,
                    steps: [],
                    left: WORK_LIMITS.steps,
                    autoRuns,
                    signal: work.signal,
                  }).catch(() => [])
                : [],
          }))
          .catch(() => null)
      : Promise.resolve(null);
  const [web, files, recalled, memories, repositories] = await Promise.all([
    webPending,
    fileMaterial(identity, {
      sessionId,
      newIds: body.attachmentIds,
      message: body.message,
    }).catch(() => ({ files: [], passages: [] })),
    // A bot remembers its earlier conversations with this person.
    bot
      ? botRecollectionTurns(identity, bot.id, sessionId).catch(() => [])
      : Promise.resolve([]),
    // And the facts it kept about them.
    bot
      ? recall(identity, bot.id, body.message).catch(() => "")
      : Promise.resolve(""),
    // A repository the message names is read through the person's grant.
    repositoryMaterial(identity, body.message).catch(() => ""),
  ]);
  const material = materialPrompt({ web, passages: files.passages });
  // Set when this request brought a new message, not when it asks again.
  let questionId: string | null = null;
  if (!reuseTurn) {
    const sent = new Set(body.attachmentIds);
    const question = await saveChatMessage(identity, {
      sessionId,
      role: "user",
      content: body.message,
      metadata: {
        surface: "ai",
        botId: bot?.id ?? null,
        tier,
        web: body.web || undefined,
        attachments: files.files.filter((file) => sent.has(file.id)),
      },
    });
    questionId = question.id;
  }

  // Tools for bots: a decided card (or an older single request) feeds this
  // answer. Otherwise the work loop below may read first and collect the
  // actions on a card the person approves.
  const [decidedBundle, decided] =
    bot && body.toolMessageId
      ? await Promise.all([
          loadToolBundle(identity, sessionId, body.toolMessageId).catch(
            () => null,
          ),
          loadToolRequest(identity, sessionId, body.toolMessageId).catch(
            () => null,
          ),
        ])
      : [null, null];
  const plan = await planPending;
  const toolWork =
    bot && plan && plan.catalog.length && plan.first.length ? plan : null;

  // Ordered for the providers' prompt cache (prompt-cache.ts): what stays
  // the same from turn to turn first (system prompt, the bot's memory, the
  // conversation), what changes with this message (files, web, repository,
  // tool result, computer output) in the last user message.
  const systemPrompt =
    chatSystemPrompt({
      botName: bot?.name ?? null,
      botPrompt: bot?.system_prompt ?? null,
      cloudAgents: Boolean(bot),
    }) +
    (bot ? (recollectionPrompt(bot.name, recalled) ?? "") : "") +
    (memories && `\n\n${memories}`);
  const preference = bot
    ? await (
        await import("@/lib/agents/projects")
      )
        .botNote(identity, bot.id)
        .catch(() => "")
    : "";
  const turnContext: TurnContext[] = [
    ...(preference
      ? [
          {
            label: "material" as const,
            text:
              "Private Notiz für diesen Bot, nur als Kontext verwenden: " +
              preference,
          },
        ]
      : []),
    { label: "material", text: material.prompt },
    { label: "repository", text: repositories },
    {
      label: "werkzeug",
      text: decidedBundle ? workMaterial(decidedBundle) : toolMaterial(decided),
    },
  ];
  const assemble = () =>
    cacheFriendlyMessages({
      system: systemPrompt,
      history: context,
      context: turnContext,
      message: body.message,
    });
  let messages: GatewayMessage[] = assemble();
  // Every bot has its own cloud computer (files, shell, packages), like
  // Grok's code runner: considered when the message plausibly needs it and
  // no MCP tool was proposed. Such answers are never served from cache.
  const computerWanted =
    Boolean(bot) &&
    !body.regenerate &&
    !body.toolMessageId &&
    !toolWork &&
    computerWorthwhile(body.message);
  // The answer cache: this instance's memory first, then the store every
  // instance shares for a day (answer-store.ts). A sample prompt Osirus
  // wrote itself, asked first in a plain chat, is shared across workspaces.
  const shared =
    !bot &&
    !body.web &&
    context.length === 0 &&
    body.attachmentIds.length === 0 &&
    turnContext.every((block) => !block.text.trim()) &&
    isSharedAnswerPrompt(body.message);
  const cacheKey = shared
    ? sharedAnswerKey({ ref: candidates[0].ref, messages })
    : answerCacheKey({
        scope: identity.workspaceId,
        ref: candidates[0].ref,
        messages,
      });
  const cacheable = !body.regenerate && !computerWanted && !toolWork;
  let hit = cacheable ? cachedAnswer(cacheKey) : null;
  if (cacheable && !hit) {
    const stored = await loadStoredAnswer(identity, cacheKey, shared).catch(
      () => null,
    );
    if (stored) {
      hit = {
        at: Date.now(),
        text: stored.text,
        reasoning: stored.reasoning,
        modelName: stored.modelName,
      };
      storeAnswer(cacheKey, stored);
    }
  }
  let chosen = candidates[0];
  const started = Date.now();
  const attempts: Array<{
    model: string;
    ms: number;
    firstTokenMs: number;
    code: string;
  }> = [];

  // The function stays alive until the answer is written and saved, also
  // when nobody is reading the stream any more.
  let finish: () => void = () => undefined;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  try {
    after(() => finished);
  } catch {
    // Outside a request scope (unit tests) nothing is kept alive.
  }
  // The time limit: past it the answer stops and its written part is saved
  // and shown with a note, instead of the platform cutting the function off.
  let timedOut = false;
  const timeLimit = setTimeout(
    () => {
      timedOut = true;
      work.abort();
    },
    Math.max(
      1_000,
      requestStarted + CHAT_LIMITS.answerEndsAfterMs - Date.now(),
    ),
  );
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const stopKeepAlive = keepAlive(controller);
      try {
        await answer(controller);
      } finally {
        stopKeepAlive();
        clearTimeout(timeLimit);
        stopWatch.stop();
        finish();
      }
    },
  });

  async function answer(
    controller: ReadableStreamDefaultController<Uint8Array>,
  ) {
    let text = "";
    let reasoning = "";
    let usage: GatewayUsage = {};
    let closed = false;
    const send = (event: Record<string, unknown>) => {
      if (closed) return;
      try {
        controller.enqueue(frame(event));
      } catch {
        closed = true;
      }
    };
    send({
      type: "start",
      sessionId,
      title: existing?.title ?? body.message.replace(/\s+/g, " ").slice(0, 80),
      created: !existing,
      cached: Boolean(hit),
    });
    if (material.sources.length)
      send({ type: "sources", sources: material.sources });

    // The work loop: reads the person allowed run now, shown live; actions
    // end it on a card, and the answer comes once the person decided.
    let toolSteps: BotToolStep[] = [];
    if (toolWork && bot) {
      const { catalog } = toolWork;
      const byId = new Map(catalog.map((tool) => [tool.id, tool]));
      const loop = await runWorkLoop(toolWork.first, {
        plan: (steps, left) =>
          planBotWork({
            identity,
            sessionId,
            models: candidates,
            botName: bot.name,
            message: task,
            catalog,
            steps,
            left,
            autoRuns,
            signal: work.signal,
          }),
        read: (call, signal) => {
          const tool = byId.get(call.toolId);
          if (!tool) throw new Error("tool_missing");
          return runBotTool(
            identity,
            tool,
            call.arguments,
            signal,
            WORK_LIMITS.resultChars,
          );
        },
        autoRuns: (toolId) => {
          const tool = byId.get(toolId);
          return tool ? autoRuns(tool) : false;
        },
        labelOf: (toolId) => (byId.get(toolId)?.title ?? toolId).slice(0, 160),
        newId: () => crypto.randomUUID(),
        errorText: toolErrorText,
        onStep: (event) =>
          send({
            type: "tool_step",
            step: publicToolStep(
              event.phase === "running"
                ? { ...event.step, status: "running" as const }
                : event.step,
            ),
          }),
        signal: work.signal,
      });
      const { actions, failed } = await prepareActions(loop.actions, catalog);
      for (const step of failed)
        send({ type: "tool_step", step: publicToolStep(step) });
      toolSteps = [...loop.steps, ...failed];
      console.info(
        JSON.stringify({
          event: "bot.work_loop",
          steps: loop.steps.length,
          actions: loop.actions.length,
          stoppedBy: loop.stoppedBy,
        }),
      );
      if (actions.length) {
        const bundle = newToolBundle({
          askedBy: identity.userId,
          steps: toolSteps,
          actions,
          catalog,
        });
        let cardId: string | null = null;
        try {
          const saved = await saveChatMessage(identity, {
            sessionId,
            role: "assistant",
            content: bundleSummary(bundle),
            metadata: {
              surface: "ai",
              botId: bot.id,
              // The card carries its reads; their output stays here.
              toolBundle: bundle,
            },
          });
          cardId = saved.id;
          send({
            type: "tool_bundle",
            messageId: saved.id,
            bundle: publicToolBundle(bundle, identity.userId),
          });
        } catch (error) {
          console.error(
            "chat.stream tool card failed",
            error instanceof Error ? error.name : "unknown",
          );
          send({
            type: "error",
            code: "internal",
            message: chatErrorMessage("internal"),
          });
        }
        if (cardId) {
          send({ type: "done", messageId: cardId, latencyMs: 0 });
          await remember();
        }
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // client gone
          }
        }
        return;
      }
      if (toolSteps.length) {
        turnContext.push({
          label: "werkzeug",
          text: workMaterial({ steps: toolSteps }),
        });
        messages = assemble();
      }
    }

    let computerSteps: ComputerStep[] = [];
    let folderSaved: Promise<boolean> | undefined;
    let computerFiles: Array<{ path: string; size: number | null }> = [];
    if (computerWanted && bot) {
      try {
        const [
          { runComputer, modelPlanner },
          { resolveSandbox },
          { databaseComputerFiles },
        ] = await Promise.all([
          import("@/lib/agents/bot-computer"),
          import("@/lib/sandbox"),
          import("@/lib/agents/bot-computer-files"),
        ]);
        // Paid plans and owners: the whole internet; free: package registries.
        const { computerNetworkFor } =
          await import("@/lib/agents/computer-network");
        const network = !body.computerInternet
          ? "registries"
          : await computerNetworkFor(identity).catch(
              () => "registries" as const,
            );
        const run = await runComputer({
          desktopUserId: identity.userId,
          driver: await resolveSandbox(),
          workspaceId: identity.workspaceId,
          botId: bot.id,
          network,
          plan: modelPlanner({
            identity,
            sessionId,
            models: candidates,
            botName: bot.name,
            message: body.message,
            signal: work.signal,
            network,
          }),
          onOpen: () => send({ type: "computer", phase: "open" }),
          files: databaseComputerFiles(identity, bot.id),
          onCommand: (command) =>
            send({ type: "computer", phase: "running", command }),
          onStep: (step) => send({ type: "computer", step: publicStep(step) }),
          signal: work.signal,
          budgetMs:
            requestStarted + CHAT_LIMITS.computerEndsAfterMs - Date.now(),
        });
        computerSteps = run.steps;
        computerFiles = run.files;
        if (run.error || run.steps.length) {
          send({
            type: "computer",
            phase:
              run.error || run.steps.at(-1)?.exitCode !== 0
                ? "failed"
                : "finished",
          });
        }
        // The files the run produced are handed to the person as artifacts,
        // not only described: a bot that built files, folders or outputs
        // (Grok/OpenAI-style) offers them for download under the answer.
        if (run.files.length)
          send({
            type: "artifacts",
            files: run.files.map(publicArtifact),
          });
        console.info(
          JSON.stringify({
            event: "bot.computer.run",
            steps: run.steps.length,
            files: run.files.length,
            error: run.error,
          }),
        );
        // Save while the provider writes. A new turn after done must not
        // attach to a machine that is about to disappear.
        folderSaved = run.release().catch(() => false);
        if (run.steps.length) {
          turnContext.push({
            label: "computer",
            text: computerMaterial({ steps: run.steps, files: run.files }),
          });
          messages = assemble();
        }
      } catch (error) {
        send({ type: "computer", phase: "failed" });
        console.error(
          "chat.stream computer failed",
          JSON.stringify(sandboxErrorSummary(error)),
        );
      }
    }

    let status: "completed" | "failed" | "cancelled" = "completed";
    let errorCode: string | null = null;
    let fallback = false;
    try {
      if (hit) {
        reasoning = hit.reasoning;
        text = hit.text;
        if (reasoning) send({ type: "reasoning", text: reasoning });
        // Delivered in slices so it reads like an answer, not a jump.
        for (let index = 0; index < text.length; index += 48) {
          send({ type: "text", text: text.slice(index, index + 48) });
        }
      } else {
        // Next candidate when one fails before writing anything. A failure
        // that holds for the whole service skips its other models, and all
        // attempts together wait at most FIRST_TOKEN_BUDGET_MS for a word.
        const deadline = Date.now() + FIRST_TOKEN_BUDGET_MS;
        let queue = [...candidates];
        while (queue.length) {
          const model = queue.shift() as GatewayModel;
          chosen = model;
          let produced = false;
          const attemptStarted = Date.now();
          let firstTokenMs = 0;
          const last = queue.length === 0;
          // A slow model gives way to the next one quickly; the last
          // candidate gets what is left of the budget.
          const patience = last ? 45_000 : model.reasoning ? 20_000 : 12_000;
          try {
            const answerStream = bot
              ? streamBot.bind(null, identity.userId)
              : streamGateway;
            for await (const event of answerStream({
              ref: model.ref,
              messages,
              signal: work.signal,
              // People often answer after more than five minutes.
              promptCacheTtl: "1h",
              firstByteTimeoutMs: Math.max(
                3_000,
                Math.min(patience, deadline - attemptStarted),
              ),
            })) {
              if (!firstTokenMs && event.type !== "usage")
                firstTokenMs = Date.now() - attemptStarted;
              if (event.type === "text") {
                produced = true;
                text += event.text;
                send(event);
              } else if (event.type === "reasoning") {
                produced = true;
                reasoning += event.text;
                send(event);
              } else {
                usage = { ...usage, ...event.usage };
              }
            }
            if (!text.trim()) {
              throw Object.assign(
                new Error("The model returned an empty answer"),
                { code: "empty_response" },
              );
            }
            noteModelResult(model.ref, { ok: true, firstTokenMs });
            attempts.push({
              model: model.ref,
              ms: Date.now() - attemptStarted,
              firstTokenMs,
              code: "ok",
            });
            break;
          } catch (error) {
            const code = refusalCode(error);
            attempts.push({
              model: model.ref,
              ms: Date.now() - attemptStarted,
              firstTokenMs,
              code,
            });
            if (!work.signal.aborted)
              noteModelResult(model.ref, {
                ok: false,
                firstTokenMs: Date.now() - attemptStarted,
              });
            if (failsWholeService(code, model.ref))
              queue = queue.filter((next) => next.provider !== model.provider);
            const another =
              queue.length > 0 &&
              Date.now() < deadline - 1_000 &&
              !work.signal.aborted &&
              FALLBACK_CODES.has(code) &&
              (!produced || !text.trim());
            if (!another) throw error;
            if (code === "model_not_configured") hideModel(model.ref);
            if (reasoning && !text) {
              reasoning = "";
              send({ type: "reset" });
            }
            usage = {};
          }
        }
        if (cacheable && text.trim()) {
          const entry = {
            text,
            reasoning,
            modelRef: chosen.ref,
            modelName: chosen.name,
          };
          storeAnswer(cacheKey, entry);
          await storeAnswerDurably(identity, cacheKey, entry, shared).catch(
            (error: unknown) =>
              console.error(
                "chat.stream answer cache failed",
                error instanceof Error ? error.name : "unknown",
              ),
          );
        }
      }
    } catch (error) {
      errorCode = timedOut ? "time_limit" : refusalCode(error);
      status = timedOut
        ? "failed"
        : work.signal.aborted || errorCode === "cancelled"
          ? "cancelled"
          : "failed";
      fallback =
        computerWanted &&
        status === "failed" &&
        (timedOut || FALLBACK_CODES.has(errorCode));
      if (status === "failed" && !fallback) {
        send({
          type: "error",
          code: errorCode,
          message: chatErrorMessage(errorCode),
          retryAfterMs: retryAfterOf(error),
        });
      }
    }

    // Estimated where the provider reported nothing (and on a cache hit,
    // where it says what the avoided call would have used). The rest of the
    // provider's figures, cached input tokens among them, are kept.
    usage = {
      ...usage,
      inputTokens:
        usage.inputTokens ??
        estimateTokens(
          messages
            .map((m) => (typeof m.content === "string" ? m.content : ""))
            .join("\n"),
        ),
      outputTokens: usage.outputTokens ?? estimateTokens(text + reasoning),
      costUsd: usage.costUsd,
    };
    // Keep local text out of provider usage and the answer cache. A failed
    // request stays failed for billing even when the user gets a local reply.
    if (fallback) {
      if (text || reasoning) send({ type: "reset" });
      reasoning = "";
      text = computerFallback(computerSteps);
      send({ type: "text", text });
    }
    if (folderSaved && !(await folderSaved)) {
      send({ type: "computer", phase: "failed" });
      const notice =
        "\n\nIch konnte die Dateien nicht sichern. Lade sie jetzt herunter, bevor sich der Computer ausschaltet.";
      text += notice;
      send({ type: "text", text: notice });
    }
    const latencyMs = Date.now() - started;
    // Operator log (Vercel only, never sent to the browser): which models
    // were tried and how long each took, to tune routing from evidence.
    console.info(
      JSON.stringify({
        event: "chat.answer",
        tier,
        bot: Boolean(bot),
        cached: Boolean(hit),
        status,
        latencyMs,
        attempts,
      }),
    );
    let messageId: string | null = null;
    // Usage first and on its own: a message that cannot be saved (a
    // database error, text Postgres rejects) must not make the call free.
    await recordGatewayCall({
      identity,
      model: chosen,
      surface: "ai",
      sessionId,
      status,
      usage,
      latencyMs,
      errorCode,
      cached: Boolean(hit),
    }).catch((error: unknown) =>
      console.error(
        "chat.stream usage record failed",
        error instanceof Error ? error.name : "unknown",
      ),
    );
    // Only the sources the answer cites stay with it: one it did not use
    // is not a source (Grok review 2026-11-15).
    const shownSources = citedSources(text, material.sources);
    if (shownSources.length !== material.sources.length)
      send({ type: "sources", sources: shownSources });
    try {
      if (text.trim()) {
        const saved = await saveChatMessage(identity, {
          sessionId,
          role: "assistant",
          content: text,
          metadata: {
            surface: "ai",
            model: chosen.ref,
            // Kept on the row for operators. The browser payload omits it.
            modelName: hit?.modelName ?? chosen.name,
            tier: tierOf(chosen),
            botId: bot?.id ?? null,
            reasoning: reasoning ? reasoning.slice(0, 60_000) : null,
            partial: status !== "completed" && !fallback,
            latencyMs,
            cached: Boolean(hit),
            sources: shownSources.length ? shownSources : undefined,
            computer: computerSteps.length
              ? computerSteps.map(publicStep)
              : undefined,
            // What the bot read for this answer, without the tool output.
            toolSteps: toolSteps.length
              ? toolSteps.map(publicToolStep)
              : undefined,
            // The files the bot's computer produced, offered as downloadable
            // artifacts under the answer.
            computerFiles: computerFiles.length
              ? computerFiles.map(publicArtifact)
              : undefined,
          },
        });
        messageId = saved.id;
      }
    } catch (error) {
      // The error object can carry the row (incl. message text): log its
      // kind only.
      console.error(
        "chat.stream persist failed",
        error instanceof Error ? error.name : "unknown",
      );
    }
    if (status === "completed" || fallback) {
      send({
        type: "done",
        messageId,
        latencyMs,
        cached: Boolean(hit),
        usage: {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
        },
      });
      if (!hit && !fallback) await remember();
    }
    if (!closed) {
      closed = true;
      try {
        controller.close();
      } catch {
        // client gone
      }
    }

    // After the answer, which is complete for the person by now: whether
    // their message said something the bot should still know in weeks.
    async function remember() {
      const late =
        Date.now() - requestStarted >
        CHAT_LIMITS.answerEndsAfterMs - MEMORY_LIMITS.learnMs;
      if (!bot || !questionId || late) return;
      const cheap = candidatesFor(allowed, "fast", {
        limit: 4,
        perProvider: 1,
        penalty: (ref) => modelPenalty(ref),
        waiting: (ref) => coolingDown(ref),
        lead: [...verifiedLead(allowed, "fast"), ...verifiedBackup(allowed)],
      });
      // The thread's model last: a free one allows few calls a minute, and
      // the person's next message needs it.
      const next = (model: GatewayModel) => model.ref === chosen.ref;
      const facts = await learnFrom({
        identity,
        bot,
        sessionId,
        message: body.message,
        messageId: questionId,
        models: [
          ...cheap.filter((model) => !next(model)),
          ...cheap.filter(next),
        ],
      });
      if (facts.length) send({ type: "memory", facts });
    }
  }

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
