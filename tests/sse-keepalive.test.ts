import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseChatFrames } from "@/components/agents-chat/sse";
import {
  KEEPALIVE_MS,
  encodeSse,
  keepAlive,
  parseSsePackets,
} from "@/lib/runtime/sse";
import type { RuntimePacket } from "@/lib/runtime/types";

// Production 2026-12-14 (journey run 49400980112): a run waited 40 seconds
// on rate-limited models without sending a byte, and the client's read
// failed with ETIMEDOUT.

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function collect() {
  const chunks: string[] = [];
  const decoder = new TextDecoder();
  let control!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      control = controller;
    },
  });
  const reader = stream.getReader();
  const drain = async () => {
    for (;;) {
      const next = await Promise.race([reader.read(), Promise.resolve(null)]);
      if (!next || next.done) return;
      chunks.push(decoder.decode(next.value));
    }
  };
  return { control: () => control, chunks, drain };
}

describe("a quiet stream", () => {
  it("sends a keepalive comment every interval until stopped", async () => {
    const { control, chunks, drain } = collect();
    const stop = keepAlive(control());
    await vi.advanceTimersByTimeAsync(KEEPALIVE_MS * 2 + 1);
    await drain();
    expect(chunks).toEqual([": keepalive\n\n", ": keepalive\n\n"]);
    stop();
    await vi.advanceTimersByTimeAsync(KEEPALIVE_MS * 3);
    await drain();
    expect(chunks).toHaveLength(2);
  });

  it("stops on its own once the stream is closed", async () => {
    const { control } = collect();
    const controller = control();
    const enqueue = vi.spyOn(controller, "enqueue");
    keepAlive(controller);
    controller.close();
    await vi.advanceTimersByTimeAsync(KEEPALIVE_MS * 3);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
});

describe("the readers", () => {
  const packet = { kind: "done", runId: "r1", status: "completed" };

  it("skip the keepalive between runtime packets", () => {
    const text = `: keepalive\n\n${encodeSse(packet as RuntimePacket)}: keepalive\n\n`;
    expect(parseSsePackets(text)).toEqual([packet]);
  });

  it("skip the keepalive between chat frames", () => {
    const { events, rest } = parseChatFrames(
      `: keepalive\n\ndata: ${JSON.stringify({ type: "done" })}\n\n: keepalive\n\n`,
    );
    expect(events).toEqual([{ type: "done" }]);
    expect(rest).toBe("");
  });
});
