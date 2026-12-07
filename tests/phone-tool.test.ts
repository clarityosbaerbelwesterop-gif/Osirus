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
        to: "+15550100",
      }),
    );

    const result = await placePhoneCall(
      { to: "+15550100", message: "Hallo, hier spricht Osirus." },
      fetchImpl as unknown as typeof fetch,
    );

    expect(result).toEqual({
      callSid: "CA123",
      status: "queued",
      from: "+12025550000",
      to: "+15550100",
      mode: "message",
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toContain("/Calls.json");
    expect(init.method).toBe("POST");
    const body = String(init.body);
    expect(body).toContain("To=%2B15550100");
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
        to: "+15550100",
      }),
    );

    const result = await placePhoneCall(
      { to: "+15550100" },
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
      placePhoneCall({ to: "+15550100" }, fetchImpl as unknown as typeof fetch),
    ).rejects.toThrow(/message is required/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("raises the provider error on a non-2xx response", async () => {
    const fetchImpl = vi.fn(async () =>
      mockResponse("Invalid To parameter", false, 400),
    );
    await expect(
      placePhoneCall(
        { to: "+15550100", message: "x" },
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
    expect(phoneCallSchema.safeParse({ to: "+15550100" }).success).toBe(true);
    expect(
      phoneCallSchema.safeParse({ to: "+15550100", message: "hi" }).success,
    ).toBe(true);
    expect(phoneCallSchema.safeParse({ to: "" }).success).toBe(false);
  });
});
