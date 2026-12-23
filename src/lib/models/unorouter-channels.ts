// UnoRouter serves one model through many channels ("provider groups"),
// each with its own price, country and handling of prompts. Its default is
// the cheapest live channel, whatever that one does with a prompt. This
// file reads its public record of a model (/api/pricing/catalog/model) and
// says which channels a customer's prompt may take. Used by the gateway
// (gateway/unorouter-lanes.ts) and by scripts/sync-unorouter-catalog.mjs,
// which runs it in plain Node: no imports here.

/**
 * - "clean": some channel outside the unsafe third countries keeps nothing
 * - "own-purpose": the channels outside them keep or train on prompts, or
 *   do not say
 * - "consent": every channel needs the account owner's consent to a
 *   transfer to a country without adequate protection
 * - "unknown": no channel listed
 */
export type DataProtection = "clean" | "own-purpose" | "consent" | "unknown";

export type Channel = {
  /** The exact group name, sent as the X-Group header. */
  group: string;
  /** USD per million tokens on this channel; null when not published. */
  input: number | null;
  output: number | null;
};

type RawChannel = { unsafe_third_country?: unknown; prompts?: unknown };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const round = (value: number) => Math.round(value * 1e6) / 1e6;

/** A name that can be sent in a header as it is. */
const HEADER_SAFE = /^[\x21-\x7e](?:[\x20-\x7e]{0,198}[\x21-\x7e])?$/;

/**
 * UnoRouter's names for channels that change the answer: "-prefix" adds a
 * hidden instruction to every request, "-nothink" leaves the reasoning out.
 * Used only when no other channel of the same rating is there.
 */
const ALTERED = /-(prefix|nothink)\b/i;

/**
 * A model's rating and the channels a prompt may take under it, cheapest
 * first: the clean ones, or for "own-purpose" those outside the unsafe
 * third countries. "consent" and "unknown" have none.
 */
export function rateChannels(detail: unknown): {
  dataProtection: DataProtection;
  channels: Channel[];
} {
  const body = isRecord(detail) ? detail : {};
  const listed: Array<[string, RawChannel]> = (
    Array.isArray(body.group_providers)
      ? body.group_providers
      : Object.entries(
          isRecord(body.group_providers) ? body.group_providers : {},
        )
  ).filter(
    (row): row is [string, RawChannel] =>
      Array.isArray(row) && typeof row[0] === "string" && isRecord(row[1]),
  );
  if (!listed.length) return { dataProtection: "unknown", channels: [] };
  const reachable = listed.filter(
    ([, channel]) => channel.unsafe_third_country === false,
  );
  if (!reachable.length) return { dataProtection: "consent", channels: [] };
  const clean = reachable.filter(([, channel]) => channel.prompts === "none");

  const ratio = Number(body.model_ratio);
  const completion = Number(body.completion_ratio);
  const factors = isRecord(body.group_ratio) ? body.group_ratio : {};
  const channels = (clean.length ? clean : reachable)
    .filter(([group]) => HEADER_SAFE.test(group))
    .map(([group]): Channel => {
      const factor = Number(factors[group]);
      if (!(ratio > 0) || !(completion > 0) || !(factor > 0))
        return { group, input: null, output: null };
      // A model ratio of 1 is 2 USD per million input tokens.
      const input = ratio * 2 * factor;
      return { group, input: round(input), output: round(input * completion) };
    })
    .sort(
      (a, b) =>
        Number(ALTERED.test(a.group)) - Number(ALTERED.test(b.group)) ||
        (a.input ?? Infinity) - (b.input ?? Infinity) ||
        a.group.localeCompare(b.group),
    );
  return {
    dataProtection: clean.length ? "clean" : "own-purpose",
    channels,
  };
}

/** One request to make: a key and the channel it asks for. */
export type Attempt<K> = { key: K; channel: Channel | null };

/** Channels tried for one request, so an outage does not add up. */
const MAX_CHANNELS = 3;

/**
 * The requests to make in order: the first key on each channel, then every
 * other key on the best one. Without channels (other services) each key once.
 */
export function attemptsFor<K>(
  keys: readonly K[],
  channels: readonly Channel[],
): Attempt<K>[] {
  if (!keys.length) return [];
  const [first, ...others] = keys;
  const lanes = channels.slice(0, MAX_CHANNELS);
  if (!lanes.length) return keys.map((key) => ({ key, channel: null }));
  return [
    ...lanes.map((channel) => ({ key: first, channel })),
    ...others.map((key) => ({ key, channel: lanes[0] })),
  ];
}

/**
 * Where to go on after a failed attempt, or -1 when it was the last: a
 * refused key or an unreachable service is the same on every channel, so
 * only another key is worth asking.
 */
export function nextAttempt<K>(
  attempts: readonly Attempt<K>[],
  index: number,
  otherKeyOnly: boolean,
) {
  if (!otherKeyOnly) return index + 1 < attempts.length ? index + 1 : -1;
  const { key } = attempts[index];
  return attempts.findIndex((entry, at) => at > index && entry.key !== key);
}
