import { beforeEach, describe, expect, it, vi } from "vitest";
import { OAuthError } from "../src/lib/connectors/oauth-client";

// The three addresses of a sign-in: what other services read about Osirus,
// where a sign-in starts, and where the person comes back to.

const world = vi.hoisted(() => ({
  signedIn: true,
  start: vi.fn(),
  finish: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("../src/lib/product/api", () => {
  const identity = { userId: "u", workspaceId: "w", organizationId: "o" };
  return {
    json: (body: unknown, status = 200) => Response.json(body, { status }),
    apiIdentity: async () => (world.signedIn ? identity : null),
    guardWrite: async (
      request: Request,
      input: {
        schema: { safeParse: (value: unknown) => { success: boolean } };
      },
    ) => {
      const body = await request.json();
      return input.schema.safeParse(body).success
        ? { ok: true, identity, body }
        : { ok: false, response: new Response(null, { status: 400 }) };
    },
  };
});
vi.mock("../src/lib/security/rate-limit", () => ({
  enforceRateLimit: async () => undefined,
}));
vi.mock("../src/lib/connectors/crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/connectors/crypto")>()),
  connectorKeyConfigured: () => true,
}));
vi.mock("../src/lib/connectors/sign-in", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/connectors/sign-in")>()),
  startSignIn: world.start,
  finishSignIn: world.finish,
}));

const document = await import("../src/app/api/mcp/oauth/client/route");
const start = await import("../src/app/api/mcp/oauth/start/route");
const callback = await import("../src/app/api/mcp/oauth/callback/route");

const SITE = "https://osirus-ai.com";
const back = (query: string) =>
  callback.GET(new Request(`${SITE}/api/mcp/oauth/callback?${query}`));
const post = (body: unknown) =>
  start.POST(
    new Request(`${SITE}/api/mcp/oauth/start`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  world.signedIn = true;
  world.start.mockReset();
  world.finish.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("what a service reads about Osirus", () => {
  it("is found under its own id and names the address people return to", async () => {
    const said = await document.GET().json();

    expect(said).toMatchObject({
      client_id: `${SITE}/api/mcp/oauth/client`,
      client_name: "Osirus",
      redirect_uris: [`${SITE}/api/mcp/oauth/callback`],
      grant_types: ["authorization_code", "refresh_token"],
      token_endpoint_auth_method: "none",
    });
  });
});

describe("starting a sign-in", () => {
  it("answers with the service's page", async () => {
    world.start.mockResolvedValue("https://login.example/authorize?x=1");

    const answer = await post({ tile: "notion" });

    expect(await answer.json()).toEqual({
      url: "https://login.example/authorize?x=1",
    });
    expect(world.start).toHaveBeenCalledWith(
      expect.anything(),
      { tile: "notion" },
      SITE,
    );
  });

  it("says why a service cannot be signed in to", async () => {
    world.start.mockRejectedValue(new OAuthError("client_required"));

    const answer = await post({ name: "X", url: "https://x.example/mcp" });

    expect(answer.status).toBe(409);
    expect(await answer.json()).toEqual({ error: "client_required" });
  });
});

describe("coming back from a service", () => {
  it.each([
    [true, "connected"],
    [false, "unanswered"],
  ])("says connected only after a live call: %s", async (works, word) => {
    world.finish.mockResolvedValue({ serverId: "s-1", name: "X", works });

    const answer = await back("code=c&state=s&iss=https%3A%2F%2Fl.example");

    expect(answer.status).toBe(303);
    expect(answer.headers.get("location")).toBe(
      `${SITE}/app/connections?${word}=s-1`,
    );
    expect(world.finish).toHaveBeenCalledWith(expect.anything(), {
      code: "c",
      state: "s",
      iss: "https://l.example",
      error: null,
    });
  });

  it("passes on neither the code nor what the service wrote", async () => {
    // Arrange
    world.finish.mockRejectedValue(new Error("secret-from-the-service"));

    // Act
    const answer = await back("code=secret-code&state=s");

    // Assert
    expect(answer.headers.get("location")).toBe(
      `${SITE}/app/connections?signin=failed`,
    );
    expect(answer.headers.get("referrer-policy")).toBe("no-referrer");
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(
      "secret",
    );
  });

  it("asks someone signed out to sign in, and redeems nothing", async () => {
    world.signedIn = false;

    const answer = await back("code=c&state=s");

    expect(answer.headers.get("location")).toBe(`${SITE}/auth/sign-in`);
    expect(world.finish).not.toHaveBeenCalled();
  });
});
