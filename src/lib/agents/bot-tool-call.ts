import "server-only";
import type { ProductIdentity } from "../auth/bootstrap";
import type { GatewayModel } from "../gateway/models";
import { completeBot } from "../gateway/bot-request";
import type { CallUse } from "../gateway/answer";
import { isOwnProviderId } from "../gateway/providers";
import {
  callCostUsd,
  estimateTokens,
  recordGatewayCall,
} from "../gateway/usage";
import type { BotTool } from "./bot-tools";
import {
  parseToolPlans,
  publicToolAction,
  workPlanMessages,
  type BotToolRequest,
  type BotToolStep,
  type PlannedCall,
} from "./bot-tool-plan";

// A slow planner answers without a tool rather than holding the reply.
const PLAN_BUDGET_MS = 8_000;
/** Models tried in order before the bot answers without a tool. */
const PLAN_MODELS = 3;

/** The request as the browser sees it: never the raw tool output. */
export function publicToolRequest(request: BotToolRequest) {
  return publicToolAction(request);
}

/**
 * One round of the bot's work loop: the calls to make next, [] when the
 * task needs no (more) tools. Every model call goes through the person's
 * quota (completeBot). Throws when no model answered, so the loop stops
 * and the bot answers with what it has.
 */
export async function planBotWork(input: {
  identity: ProductIdentity;
  sessionId: string | null;
  models: GatewayModel[];
  botName: string;
  message: string;
  catalog: BotTool[];
  steps: readonly BotToolStep[];
  left: number;
  autoRuns: (tool: BotTool) => boolean;
  signal?: AbortSignal;
  /** Longer when nobody is waiting for the answer. */
  budgetMs?: number;
  onCall?: (use: CallUse) => void;
}): Promise<PlannedCall[]> {
  const started = Date.now();
  const deadline = AbortSignal.timeout(input.budgetMs ?? PLAN_BUDGET_MS);
  const signal = input.signal
    ? AbortSignal.any([deadline, input.signal])
    : deadline;
  const catalog = toolsForPlanning(input.message, input.catalog);
  const messages = workPlanMessages({
    botName: input.botName,
    message: input.message,
    tools: catalog.map((tool) => ({
      id: tool.id,
      title: tool.title,
      summary: tool.summary,
      kind: input.autoRuns(tool) ? ("read" as const) : ("act" as const),
    })),
    steps: input.steps,
    left: input.left,
    guidance: catalog.flatMap((tool) => tool.guidance ?? []),
  });
  const attempts: string[] = [];
  for (const model of input.models.slice(0, PLAN_MODELS)) {
    if (signal.aborted) break;
    const callStarted = Date.now();
    try {
      const result = await completeBot(input.identity.userId, {
        ref: model.ref,
        messages,
        maxTokens: 2_500,
        temperature: 0,
        signal,
      });
      const usage = {
        ...result.usage,
        inputTokens:
          result.usage.inputTokens ??
          estimateTokens(messages.map((entry) => entry.content).join("\n")),
        outputTokens: result.usage.outputTokens ?? estimateTokens(result.text),
      };
      await recordGatewayCall({
        identity: input.identity,
        model,
        surface: "ai",
        sessionId: input.sessionId,
        status: "completed",
        usage,
        latencyMs: Date.now() - callStarted,
      }).catch(() => undefined);
      input.onCall?.({
        costUsd: isOwnProviderId(model.provider)
          ? 0
          : callCostUsd(model, usage),
        tokens: usage.inputTokens + usage.outputTokens,
      });
      const calls = parseToolPlans(
        result.text,
        catalog.map((tool) => tool.id),
      );
      // Operator log only: how the round went, never the message or arguments.
      console.info(
        JSON.stringify({
          event: "bot.tool_plan",
          tools: input.catalog.length,
          round: input.steps.length,
          decided: calls.map((call) => call.toolId),
          ms: Date.now() - started,
          failed: attempts,
        }),
      );
      return calls;
    } catch (error) {
      attempts.push(
        `${model.ref}:${error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "error"}`,
      );
    }
  }
  console.info(
    JSON.stringify({
      event: "bot.tool_plan",
      tools: input.catalog.length,
      round: input.steps.length,
      decided: null,
      ms: Date.now() - started,
      failed: attempts,
    }),
  );
  throw Object.assign(new Error("planner_unavailable"), {
    code: "planner_unavailable",
  });
}

// Words that carry no topic. Kept short: a missed stopword only costs one
// planning call, a wrong one could hide a tool.
const STOPWORDS = new Set(
  "aber alle also auch bitte dann dass dein deine denn diese dieser dieses doch eine einem einen einer eines etwas habe haben hast hier ihre immer jetzt kann kannst mehr mein meine mich mir nach nicht noch nur oder ohne sehr sein sich sind soll über und unter viel welche wenn wie wird wirst wurde zum zur about after also and are can could does each from have here into just like make more most only other over please some than that the their them then there these they this tool tools using what when where which with would your".split(
    " ",
  ),
);

const INTENT =
  /\b(nutze|nutz|benutze|verwende|frag|frage nach|such|suche|schau|prüfe|ruf|anruf|anrufen|telefon|sprech|voice|aufrufen|werkzeug|tool|mcp|use|call|ask|look up|search|check)\b/i;

function words(text: string) {
  return new Set(
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length >= 5 && !STOPWORDS.has(word)),
  );
}

/**
 * Whether a message could plausibly want one of these tools. False skips
 * the planning model call (seconds before every answer): no tool named or
 * hinted at, no link or owner/repo, no topic word shared with any tool.
 */
export function toolPlanWorthwhile(
  message: string,
  catalog: Array<
    { id: string; title: string; summary: string } & Pick<BotTool, "wanted">
  >,
) {
  if (INTENT.test(message)) return true;
  if (/https?:\/\/|\b[\w.-]+\/[\w.-]+\b/.test(message)) return true;
  if (catalog.some((tool) => tool.wanted?.(message))) return true;
  const said = words(message);
  if (!said.size) return false;
  for (const tool of catalog) {
    // A tool that says itself what it is for is not guessed at by words.
    if (tool.wanted) continue;
    const vocabulary = words(`${tool.id} ${tool.title} ${tool.summary}`);
    for (const word of said) if (vocabulary.has(word)) return true;
  }
  return false;
}

/** Tools shown to the planner at most: a longer list costs tokens and aim. */
export const PLAN_TOOL_LIMIT = 40;

/**
 * The tools the planner sees for one message: all of them when they fit,
 * otherwise the ones sharing the most topic words with the message (a tool
 * named by id or title first), in catalog order on a tie. Nothing is lost:
 * the next message is ranked again against the whole catalog.
 */
export function toolsForPlanning<
  T extends { id: string; title: string; summary: string } & Pick<
    BotTool,
    "wanted"
  >,
>(message: string, catalog: T[], limit = PLAN_TOOL_LIMIT): T[] {
  if (catalog.length <= limit) return catalog;
  const said = words(message);
  const lower = message.toLowerCase();
  return catalog
    .map((tool, index) => {
      const vocabulary = words(`${tool.id} ${tool.title} ${tool.summary}`);
      let score = 0;
      for (const word of said) if (vocabulary.has(word)) score += 1;
      if (mentions(lower, tool.id.toLowerCase())) score += 100;
      if (tool.wanted?.(message)) score += 100;
      if (tool.title && lower.includes(tool.title.toLowerCase())) score += 50;
      return { tool, index, score };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .sort((a, b) => a.index - b.index)
    .map((entry) => entry.tool);
}

/** The id stands on its own in the text, not as part of a longer id. */
function mentions(text: string, id: string) {
  let from = text.indexOf(id);
  while (from >= 0) {
    const before = text[from - 1] ?? " ";
    const after = text[from + id.length] ?? " ";
    if (!/[\w.]/.test(before) && !/\w/.test(after)) return true;
    from = text.indexOf(id, from + 1);
  }
  return false;
}
