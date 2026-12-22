import { describe, expect, it } from "vitest";
import { savedUse, shownUse, undecided } from "../src/lib/ui/tool-review";

const tool = (over: Partial<Parameters<typeof savedUse>[0]> = {}) => ({
  name: "list_issues",
  enabled: false,
  readsOnly: false,
  reviewedAt: null,
  ...over,
});
const FIRST = { first: true, listed: true };

describe("what is suggested for a tool nobody decided about", () => {
  it("is only reading where a listed service says so", () => {
    const reads = shownUse(tool({ serverSaysReads: true }), FIRST);

    expect(reads).toBe("reads");
  });

  it("is asking where the service says nothing", () => {
    expect(shownUse(tool(), FIRST)).toBe("asks");
  });

  it.each([
    "send_message",
    "createIssue",
    "notion-update-page",
    "API-post-page",
  ])("is asking for %s, whatever the service says", (name) => {
    expect(shownUse(tool({ name, serverSaysReads: true }), FIRST)).toBe("asks");
  });

  it("is asking for a server someone typed in, whatever it says", () => {
    const use = shownUse(tool({ serverSaysReads: true }), {
      first: true,
      listed: false,
    });

    expect(use).toBe("asks");
  });

  it("is off for a description that tried to give orders", () => {
    expect(shownUse(tool({ flagged: true }), FIRST)).toBe("off");
  });
});

describe("after the first decision", () => {
  const decided = [
    tool({ enabled: true, reviewedAt: "2026-12-22T10:00:00Z" }),
    tool({ serverSaysReads: true }),
  ];

  it("shows what counts, and a tool that came later as off", () => {
    const first = undecided(decided);

    expect(first).toBe(false);
    expect(
      decided.map((entry) => shownUse(entry, { first, listed: true })),
    ).toEqual(["asks", "off"]);
  });

  it("stays decided when everything was left off", () => {
    expect(undecided([tool({ reviewedAt: "2026-12-22T10:00:00Z" })])).toBe(
      false,
    );
  });
});
