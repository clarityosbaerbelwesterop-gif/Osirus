import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Back from Stripe Checkout: the person reads the outcome in one line. The
// unlock itself (POST /api/billing/sync) is tested in billing-webhook.

const query = vi.hoisted(() => ({ value: "" }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(query.value),
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode }) =>
    createElement("a", { href: props.href }, props.children),
}));

const { BillingReturn } =
  await import("../src/components/billing/billing-return");

function render(search: string) {
  query.value = search;
  return renderToStaticMarkup(createElement(BillingReturn));
}

describe("back from Stripe Checkout", () => {
  it("says nothing on an ordinary visit", () => {
    expect(render("")).toBe("");
    // A success without the session to check unlocks nothing and says so not.
    expect(render("billing=success")).toBe("");
  });

  it("confirms the payment is being unlocked, politely and live", () => {
    const html = render("billing=success&session_id=cs_test_abc12345");
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("Zahlung erhalten");
  });

  it("tells a cancelled purchase that nothing was charged", () => {
    const html = render("billing=cancelled");
    expect(html).toContain("Der Kauf wurde abgebrochen");
    expect(html).toContain("nichts berechnet");
    expect(html).toContain('aria-label="Hinweis schließen"');
  });
});
