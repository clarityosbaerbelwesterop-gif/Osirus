import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// The env schema is parsed at import time, so the Twilio variables must be
// set before the module loads. They are read once; the tool reads them again
// through the parsed `env`, so a fresh import per case is handled by the
// module cache being stable across the file (values set here win).
process.env.TWILIO_ACCOUNT_SID = "ACtest123";
process.env.TWILIO_AUTH_TOKEN = "test-token";
process.env.TWILIO_PHONE_NUMBER = "+12025550000";

const {
  phoneToolConfigured,
  phoneToolDefinition,
  placePhoneCall,
  phoneCallSchema,
} = await import("../src/lib/agents/phone-tool");

function mockResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  } as unknown as Response;
}

describe("phone tool (Twilio)", () => {
  beforeEach(() => {
    // Reset the optional voice webhook between cases.
    delete process.env.TWILIO_VOICE_WEBHOOK_URL;
  });

  it("reports whether a call can actually be placed (runtime check)", () => {
    const original = process.env.TWILIO_ACCOUNT_SID;
    delete process.env.TWILIO_ACCOUNT_SID;
    try {
      expect(phoneToolConfigured()).toBe(false);
    } finally {
      process.env.TWILIO_ACCOUNT_SID = original!;
    }
    // The tool is always offered; this only reports whether it can dial.
    expect(phoneToolConfigured()).toBe(true);
  });

  it("places a fixed-message call via TwiML <Say>", async () => {
    const fetchImpl = vi.fn(async () =>
      mockResponse({
        sid: "CA123",
        status: "queued",
        from: "+12025550000",
        to: "+4930123456",
      }),
    );

    const result = await placePhoneCall(
      { to: "+4930123456", message: "Hallo, hier spricht Osirus." },
      fetchImpl as unknown as typeof fetch,
    );

    expect(result).toEqual({
      callSid: "CA123",
      status: "queued",
      from: "+12025550000",
      to: "+4930123456",
      mode: "message",
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toContain("/Calls.json");
    expect(init.method).toBe("POST");
    const body = String(init.body);
    expect(body).toContain("To=%2B4930123456");
    // URLSearchParams encodes the TwiML, so the tags appear percent-encoded.
    expect(body).toContain("%3CSay%3E");
    expect(body).toContain("Hallo");
    // Basic auth header carries the account SID and token.
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toMatch(/^Basic /);
  });

  it("bridges a voice call to the configured webhook", async () => {
    process.env.TWILIO_VOICE_WEBHOOK_URL = "https://example.com/voice";
    const fetchImpl = vi.fn(async () =>
      mockResponse({
        sid: "CAvoice",
        status: "queued",
        from: "+12025550000",
        to: "+4930123456",
      }),
    );

    const result = await placePhoneCall(
      { to: "+4930123456" },
      fetchImpl as unknown as typeof fetch,
    );
    expect(result.mode).toBe("voice");
    const body = String(
      (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body,
    );
    expect(body).toContain("Url=https%3A%2F%2Fexample.com%2Fvoice");
    // No TwiML when a voice webhook is set.
    expect(body).not.toContain("%3CSay%3E");
  });

  it("requires a message when there is no voice webhook", async () => {
    const fetchImpl = vi.fn(async () => mockResponse({ sid: "CA1" }));
    await expect(
      placePhoneCall(
        { to: "+4930123456" },
        fetchImpl as unknown as typeof fetch,
      ),
    ).rejects.toThrow(/message is required/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("raises the provider error on a non-2xx response", async () => {
    const fetchImpl = vi.fn(async () =>
      mockResponse("Invalid To parameter", false, 400),
    );
    await expect(
      placePhoneCall(
        { to: "+4930123456", message: "x" },
        fetchImpl as unknown as typeof fetch,
      ),
    ).rejects.toThrow(/twilio_call_failed: 400/);
  });

  it("exposes a high-risk external tool definition", () => {
    const tool = phoneToolDefinition();
    expect(tool.id).toBe("phone.call");
    expect(tool.risk).toBe("high");
    expect(tool.effect).toBe("external");
    expect(tool.trust).toBe("builtin");
    expect(tool.arms).toContain("general");
    // The schema accepts a number and an optional message.
    expect(phoneCallSchema.safeParse({ to: "+4930123456" }).success).toBe(true);
    expect(
      phoneCallSchema.safeParse({ to: "+4930123456", message: "hi" }).success,
    ).toBe(true);
    expect(phoneCallSchema.safeParse({ to: "" }).success).toBe(false);
  });
});

// Review 2026-12-06 (PR #200/#201): calls run on the platform's Twilio
// account and were limited only by length -- any account could have its bot
// dial premium-rate or far-away numbers at the operator's cost.
describe("which numbers a bot may call", () => {
  it("calls only allowed countries and never premium or special numbers", async () => {
    // Arrange
    const { phoneNumberRefusal } = await import("../src/lib/agents/phone-tool");

    // Act + Assert
    expect(phoneNumberRefusal("+4930123456")).toBeNull();
    expect(phoneNumberRefusal("+491701234567")).toBeNull();
    expect(phoneNumberRefusal("+4312345678")).toBeNull();
    expect(phoneNumberRefusal("+49900123456")).toMatch(/Mehrwertnummern/);
    expect(phoneNumberRefusal("+491371234567")).toMatch(/Mehrwertnummern/);
    expect(phoneNumberRefusal("+41900123456")).toMatch(/Mehrwertnummern/);
    expect(phoneNumberRefusal("+15550100")).toMatch(/freigeschalteten Ländern/);
    expect(phoneNumberRefusal("+882123456789")).toMatch(/freigeschalteten/);
    expect(phoneNumberRefusal("030123456")).toMatch(/internationalen Format/);
  });

  it("follows the operator's country list", async () => {
    const { phoneNumberRefusal } = await import("../src/lib/agents/phone-tool");
    process.env.TWILIO_ALLOWED_PREFIXES = "+1, +49";
    try {
      expect(phoneNumberRefusal("+12025550123")).toBeNull();
      expect(phoneNumberRefusal("+4312345678")).toMatch(/freigeschalteten/);
    } finally {
      delete process.env.TWILIO_ALLOWED_PREFIXES;
    }
  });

  it("never dials a refused number, and asks the guard first", async () => {
    // Arrange
    const { phoneToolDefinition } =
      await import("../src/lib/agents/phone-tool");
    const calls: string[] = [];
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url) => {
        calls.push(String(url));
        return Response.json({ sid: "CA1", status: "queued" });
      });
    const order: string[] = [];
    const refusing = phoneToolDefinition({
      guard: async () => {
        order.push("guard");
        throw new Error("Telefonanrufe gibt es in den bezahlten Plänen.");
      },
    });
    const context = {
      runId: "r",
      stageId: "s",
      armId: "general" as const,
      organizationId: "o",
      workspaceId: "w",
    };

    // Act + Assert: a refusing guard stops the call; a premium number too.
    await expect(
      refusing.run({ to: "+4930123456", message: "Hallo" }, context),
    ).rejects.toThrow(/bezahlten Plänen/);
    const allowing = phoneToolDefinition({ guard: async () => undefined });
    await expect(
      allowing.run({ to: "+49900123456", message: "Hallo" }, context),
    ).rejects.toThrow(/Mehrwertnummern/);
    expect(order).toEqual(["guard"]);
    expect(calls).toEqual([]);
    fetchSpy.mockRestore();
  });
});
