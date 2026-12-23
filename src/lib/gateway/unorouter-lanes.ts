import { catalogModel } from "@/lib/models/catalog";
import { rateChannels, type Channel } from "@/lib/models/unorouter-channels";
import type { ProviderSpec } from "./providers";

// Which UnoRouter channel a prompt is sent to. Left alone, UnoRouter takes
// the cheapest live channel, which often sits in a country without adequate
// data protection and keeps what it receives; whether it refuses such a call
// is a setting of the account and still being rolled out there. So every
// call names its channel (X-Group), and only one a customer's prompt may
// take. Channels come and go within hours: UnoRouter's public record of the
// model is read again every half hour, and the snapshot in the repository
// stands in while it cannot be read.

const HOST = "api.unorouter.com";
const FRESH_MS = 30 * 60 * 1000;
/** After a failed reading the snapshot decides for this long. */
const RETRY_MS = 60 * 1000;
/** A person waits for this once per model, half hour and instance. */
const TIMEOUT_MS = 1_500;

const readings = new Map<string, { until: number; channels: Channel[] }>();
const inflight = new Map<string, Promise<Channel[]>>();

function snapshotChannels(model: string): Channel[] {
  return [...(catalogModel(model)?.channels ?? [])];
}

async function read(
  origin: string,
  model: string,
  fetchImpl: typeof fetch,
  now: number,
): Promise<Channel[]> {
  try {
    const response = await fetchImpl(
      `${origin}/api/pricing/catalog/model?model=${encodeURIComponent(model)}`,
      {
        // The record is public; the docs ask for the header anyway. Nothing
        // but the model's name is sent.
        headers: { Authorization: "Bearer none", Accept: "application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    const body: unknown = response.ok ? await response.json() : null;
    const rated = rateChannels(body);
    // "unknown" is no answer (a refusal, an offline model): the snapshot.
    if (rated.dataProtection !== "unknown") {
      readings.set(model, { until: now + FRESH_MS, channels: rated.channels });
      return rated.channels;
    }
  } catch {
    // Unreachable or too slow: the snapshot.
  }
  const channels = readings.get(model)?.channels ?? snapshotChannels(model);
  readings.set(model, { until: now + RETRY_MS, channels });
  return channels;
}

/**
 * The channels a prompt to this model may take, cheapest first. Empty: none
 * right now, and the model must not be asked. Null for another service.
 */
export async function channelsFor(
  provider: Pick<ProviderSpec, "id" | "chatUrl">,
  model: string,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<Channel[] | null> {
  if (provider.id !== "unorouter") return null;
  const known = readings.get(model);
  if (known && known.until > now) return known.channels;
  let url: URL;
  try {
    url = new URL(provider.chatUrl);
  } catch {
    return snapshotChannels(model);
  }
  // A proxy in UNOROUTER_BASE_URL has no public catalog.
  if (url.hostname !== HOST) return snapshotChannels(model);
  const running = inflight.get(model);
  if (running) return running;
  const next = read(url.origin, model, fetchImpl, now).finally(() =>
    inflight.delete(model),
  );
  inflight.set(model, next);
  return next;
}

/** The header that keeps a call on its channel. */
export function channelHeader(channel: Channel | null): Record<string, string> {
  return channel ? { "X-Group": channel.group } : {};
}

/** Test hook: forget what was read. */
export function resetUnoRouterLanes() {
  readings.clear();
  inflight.clear();
}
