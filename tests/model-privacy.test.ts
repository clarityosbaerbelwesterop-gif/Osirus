import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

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
  useRouter: () => ({ push: () => undefined, replace: () => undefined }),
}));

describe("model names stay off the answer", () => {
  it("does not render a model name under Kopieren / Neu", async () => {
    const { MessageView } =
      await import("../src/components/agents-chat/agents-chat");
    const html = renderToStaticMarkup(
      createElement(MessageView, {
        message: {
          id: "m2",
          role: "assistant",
          content: "Ich bin Osirus.",
          modelName: "Nemotron 3 Ultra 550B A55b",
          cached: false,
        },
        botName: "Florian",
        botSeed: "florian",
        isLast: true,
        busy: false,
        onRegenerate: () => undefined,
        onHandoff: () => undefined,
        onToolDecision: () => undefined,
      }),
    );
    expect(html).toContain("Kopieren");
    expect(html).toContain("Neu");
    expect(html).not.toContain("Nemotron");
    expect(html).not.toContain("550B");
    expect(html).not.toContain("A55b");
    expect(html).not.toContain("ac-answered-by");
  });

  it("can say an answer came from the cache without naming a model", async () => {
    const { MessageView } =
      await import("../src/components/agents-chat/agents-chat");
    const html = renderToStaticMarkup(
      createElement(MessageView, {
        message: {
          id: "m3",
          role: "assistant",
          content: "Hallo.",
          modelName: "Qwen3 235B A22b",
          cached: true,
        },
        botName: null,
        botSeed: null,
        isLast: false,
        busy: false,
        onRegenerate: () => undefined,
        onHandoff: () => undefined,
        onToolDecision: () => undefined,
      }),
    );
    expect(html).toContain("aus dem Cache");
    expect(html).not.toContain("Qwen");
    expect(html).not.toContain("235B");
  });
});
