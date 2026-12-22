import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { connectionsFixture } from "../src/app/ui-fixtures/fixtures";
import type { SignInOutcome } from "../src/components/connections/services";
import type { McpServerView } from "../src/lib/connectors/mcp-types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));

const { Services } = await import("../src/components/connections/services");

const { services, mcp } = connectionsFixture();
const linear: McpServerView = mcp.servers.find((server) => server.personal)!;

const page = (outcome: SignInOutcome, server: Partial<McpServerView> = {}) =>
  renderToStaticMarkup(
    createElement(Services, {
      tiles: services,
      servers: [{ ...linear, ...server }],
      outcome,
    }),
  );

describe("back from a service's sign-in page", () => {
  it("says connected and asks for the first look at the tools", () => {
    const html = page({ connected: linear.id });

    expect(html).toContain("Linear ist verbunden.");
    expect(html).toContain("Übernehmen");
  });

  it("does not say connected while the service has not answered", () => {
    // Whatever the address claims: what counts is the recorded check.
    const html = page({ connected: linear.id }, { status: "failed" });

    expect(html).not.toContain("ist verbunden");
    expect(html).toContain("antwortet noch nicht");
    expect(html).toContain("Antwortet nicht");
  });

  it("says nothing about a connection this person does not have", () => {
    const html = page({ connected: crypto.randomUUID() });

    expect(html).not.toContain("ist verbunden");
  });

  it("tells a cancelled sign-in from a failed one, and never repeats the address", () => {
    expect(page({ failed: "denied" })).toContain(
      "Du hast die Anmeldung abgebrochen.",
    );
    const unknown = page({ failed: "constructor" });

    expect(unknown).toContain("Die Anmeldung hat nicht geklappt.");
    expect(unknown).not.toContain("constructor");
  });
});

describe("a connection whose sign-in ran out", () => {
  it("offers to sign in again, and no check that cannot succeed", () => {
    const html = page({}, { signIn: "expired", status: "failed" });

    expect(html).toContain("Neu anmelden");
    expect(html).not.toContain("Erneut prüfen");
  });
});
