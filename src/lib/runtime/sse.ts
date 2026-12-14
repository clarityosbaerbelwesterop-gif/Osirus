import type { RuntimePacket } from "./types";

export function encodeSse(packet: RuntimePacket) {
  return `data: ${JSON.stringify(packet)}\n\n`;
}

export function parseSsePackets(input: string) {
  return input
    .split(/\r?\n\r?\n/)
    .map((frame) =>
      frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("\n"),
    )
    .filter(Boolean)
    .map((payload) => JSON.parse(payload) as RuntimePacket);
}

/** How often a quiet stream says it is alive. */
export const KEEPALIVE_MS = 15_000;
const KEEPALIVE_FRAME = new TextEncoder().encode(": keepalive\n\n");

/**
 * An SSE comment every KEEPALIVE_MS while the stream is open: readers skip
 * it, but the connection carries bytes. Production 2026-12-14 (journey run
 * 49400980112): a run waited 40 seconds on rate-limited models without
 * sending a byte, and the client's read failed with ETIMEDOUT. Returns the
 * stop function; a closed stream stops it as well.
 */
export function keepAlive(
  controller: ReadableStreamDefaultController<Uint8Array>,
  everyMs = KEEPALIVE_MS,
) {
  const timer = setInterval(() => {
    try {
      controller.enqueue(KEEPALIVE_FRAME);
    } catch {
      clearInterval(timer);
    }
  }, everyMs);
  return () => clearInterval(timer);
}
