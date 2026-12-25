import { describe, expect, it } from "vitest";
import { writtenSince } from "../src/components/agents-chat/room-news";

const said = (id: string, role = "assistant") => ({ id, role, content: id });

describe("what a bot has written into an open room", () => {
  it("is everything after the last message on the screen", () => {
    const saved = [said("q", "user"), said("a"), said("b"), said("c")];
    expect(writtenSince(saved, [said("local", "user"), said("a")])).toEqual([
      said("b"),
      said("c"),
    ]);
    expect(writtenSince(saved, [said("c")])).toEqual([]);
  });

  it("is nothing while the page is ahead of the thread", () => {
    const saved = [said("a"), said("b")];
    // A question on its way, an answer not saved yet, an empty room.
    expect(writtenSince(saved, [said("a"), said("q", "user")])).toEqual([]);
    expect(writtenSince(saved, [said("a"), said("local")])).toEqual([]);
    expect(writtenSince(saved, [])).toEqual([]);
  });
});
