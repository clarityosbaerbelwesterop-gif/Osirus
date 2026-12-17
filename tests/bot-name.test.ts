import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  acceptBotName,
  BOT_NAME_FALLBACK,
  defaultGroupBotIds,
  displayBotName,
  repairMojibake,
} from "../src/lib/agents/bot-name";

vi.mock("next/link", () => ({
  default: (props: {
    href: string;
    children?: ReactNode;
    className?: string;
  }) =>
    createElement(
      "a",
      { href: props.href, className: props.className },
      props.children,
    ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined }),
}));

describe("bot names", () => {
  it("repairs UTF-8 that was read as Latin-1 and keeps a real name", () => {
    const broken = Buffer.from("Müller", "utf8").toString("latin1");
    expect(broken).not.toBe("Müller");
    expect(repairMojibake(broken)).toBe("Müller");
    expect(acceptBotName("  Ada  ")).toBe("Ada");
    expect(acceptBotName("Tom & Jerry")).toBe("Tom & Jerry");
    expect(acceptBotName("🤖")).toBe("🤖");
  });

  it("refuses the production garbage string and does not invent a stored name", () => {
    const garbage = "7:€&:€;&;€;&";
    expect(acceptBotName(garbage)).toBeNull();
    expect(acceptBotName("7:€:&:€;&;€;&")).toBeNull();
    expect(acceptBotName("€€")).toBeNull();
    expect(acceptBotName("42")).toBeNull();
    expect(displayBotName(garbage)).toBe(BOT_NAME_FALLBACK);
    // The fallback is a display value. acceptBotName does not return it as
    // something to write over the stored row.
    expect(acceptBotName(garbage)).not.toBe(BOT_NAME_FALLBACK);
  });

  it("renders the fallback and never the garbage string", async () => {
    const { BotsHub } = await import("../src/components/bots/bots-hub");
    const html = renderToStaticMarkup(
      createElement(BotsHub, {
        bots: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            name: "7:€&:€;&;€;&",
            status: "active",
            role: null,
            tier: "balanced",
          },
          {
            id: "22222222-2222-4222-8222-222222222222",
            name: "Mark",
            status: "active",
            role: "Software Engineer",
            tier: "top",
          },
        ],
        groups: [],
      }),
    );
    expect(html).toContain(BOT_NAME_FALLBACK);
    expect(html).toContain("Mark");
    expect(html).not.toContain("€");
    expect(html).not.toContain("Top-Modell");
    expect(html).toContain("Software Engineer");
  });

  it("preselects at most the twelve bots accepted by the group endpoint", () => {
    const bots = Array.from({ length: 13 }, (_, id) => ({
      id: String(id),
      name: "Ada " + id,
      status: "active",
    }));
    expect(defaultGroupBotIds(bots)).toHaveLength(12);
  });

  it("does not preselect a bot whose stored name is not a name", () => {
    expect(
      defaultGroupBotIds([
        { id: "ada", name: "Ada", status: "active" },
        { id: "bea", name: "Bea", status: "active" },
        { id: "junk", name: "7:€&:€;&;€;&", status: "active" },
        { id: "paused", name: "Cleo", status: "paused" },
      ]),
    ).toEqual(["ada", "bea"]);
  });
});
