import "server-only";
import { forUser } from "../billing/enforce";
import { GatewayProvider } from "./provider";
import { isOwnProviderId, parseModelRef } from "./providers";
import {
  completeGateway,
  streamGateway,
  type StreamOptions,
  type GatewayEvent,
  type GatewayUsage,
} from "./stream";

// The bot router chooses one candidate at a time. Preserve its deadlines,
// reasoning frames and cost data while checking every attempt with forUser.
class BotRequest extends GatewayProvider {
  constructor(private readonly request: StreamOptions) {
    super({ ref: request.ref });
  }

  override async complete() {
    return { ...(await completeGateway(this.request)), ref: this.request.ref };
  }

  override async *stream() {
    for await (const event of streamGateway(this.request)) {
      if (event.type === "usage") yield event;
      else
        yield {
          type: "delta" as const,
          text: event.text,
          reasoning: event.type === "reasoning",
        };
    }
  }
}

// The chat owns its scoped answer cache. Keep the original multimodal
// messages on the request so the generic text cache never replays a plan.
function attempt(options: StreamOptions) {
  return {
    requestId: crypto.randomUUID(),
    role: "STRONG" as const,
    messages: [],
    signal: options.signal,
  };
}

export function completeBot(
  userId: string,
  options: StreamOptions,
): Promise<{ text: string; usage: GatewayUsage }> {
  return forUser(new BotRequest(options), userId).complete(attempt(options));
}

/**
 * On one of the person's own keys, and nothing else: their provider bills the
 * call and it spends none of their budget here, so a used-up budget does not
 * stop it.
 */
export async function completeOnOwnKey(
  options: StreamOptions,
): Promise<{ text: string; usage: GatewayUsage }> {
  if (!isOwnProviderId(parseModelRef(options.ref)?.provider ?? ""))
    throw new Error("Only for a model on the person's own key.");
  return new BotRequest(options).complete();
}

export async function* streamBot(
  userId: string,
  options: StreamOptions,
): AsyncIterable<GatewayEvent> {
  for await (const event of forUser(new BotRequest(options), userId).stream(
    attempt(options),
  )) {
    if (event.type === "usage") yield event;
    else
      yield {
        type: "reasoning" in event && event.reasoning ? "reasoning" : "text",
        text: event.text,
      };
  }
}
