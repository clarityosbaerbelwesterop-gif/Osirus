import "server-only";
import { z } from "zod";
import type { ToolDefinition } from "../tools/registry";

// A phone tool for bots, built on Twilio's REST API.
//
// A bot answers in a streaming chat and cannot pause mid-answer, so a call is
// never placed on its own: the bot proposes a phone.call through the same
// tool-request flow every other bot tool uses, the person approves the exact
// number and message, and only then is the call placed. That approval is the
// "human approval before dialing" gate the phone skill requires -- it lives in
// the existing bot-tool machinery, not here.
//
// Two shapes, both outbound:
//   - A fixed message: Twilio reads the text aloud with a <Say> TwiML document.
//   - A voice conversation: the call is bridged to the operator's own
//     STT -> LLM -> TTS webhook (TWILIO_VOICE_WEBHOOK_URL), which holds the
//     real two-way conversation.
//
// The tool returns the provider's call record (call SID, status, from/to),
// never a fabricated outcome. The tool is a standard, always-offered option:
// like the platform model keys behind the Grok bot, the Twilio keys live
// platform-side (TWILIO_* in the deployment environment) and the bot owner
// never enters credentials. If the platform has not configured telephony
// yet, the call fails cleanly with provider_not_configured and the bot says
// so.

export const phoneCallSchema = z.object({
  /** E.164 number to call, e.g. "+15550100". */
  to: z.string().min(3).max(32),
  /** Message read aloud when no voice webhook is configured. */
  message: z.string().min(1).max(1_500).optional(),
});

export type PhoneCallInput = z.infer<typeof phoneCallSchema>;

export type PhoneCallResult = {
  callSid: string;
  status: string;
  from: string;
  to: string;
  /** Voice conversation (bridged to the webhook) or a fixed message. */
  mode: "voice" | "message";
};

/**
 * Whether the platform has configured Twilio telephony. The tool itself is
 * always offered as a standard option; this only reports whether a call can
 * actually be placed, so a misconfigured deployment fails honestly instead
 * of dialing blind.
 */
export function phoneToolConfigured() {
  return Boolean(
    process.env.TWILIO_ACCOUNT_SID &&
    process.env.TWILIO_AUTH_TOKEN &&
    process.env.TWILIO_PHONE_NUMBER,
  );
}

type TwilioCallResponse = {
  sid?: string;
  status?: string;
  from?: string;
  to?: string;
};

/**
 * Place an outbound call via the Twilio REST API.
 *
 * The fetch is injected so the tool is unit-testable without real credentials
 * or network. The Twilio variables are read from the environment at call time
 * (not from the parsed env snapshot) so an operator can change them without a
 * restart and tests can vary them per case. A non-2xx response raises with the
 * provider's own error text.
 */
export async function placePhoneCall(
  input: PhoneCallInput,
  fetchImpl: typeof fetch = fetch,
): Promise<PhoneCallResult> {
  if (!phoneToolConfigured()) {
    throw new Error("provider_not_configured");
  }
  const sid = process.env.TWILIO_ACCOUNT_SID!;
  const token = process.env.TWILIO_AUTH_TOKEN!;
  const from = process.env.TWILIO_PHONE_NUMBER!;
  const voiceUrl = process.env.TWILIO_VOICE_WEBHOOK_URL;
  const mode: PhoneCallResult["mode"] = voiceUrl ? "voice" : "message";

  // A voice conversation needs a message anyway as the opening line when no
  // webhook is set; without a webhook and without a message there is nothing
  // to say, so the call would be empty.
  if (!voiceUrl && !input.message?.trim()) {
    throw new Error(
      "invalid_input: a message is required without a voice webhook",
    );
  }

  // Twilio's REST API authenticates with HTTP Basic auth (SID / token).
  const auth = Buffer.from(`${sid}:${token}`).toString("base64");
  const body = new URLSearchParams({
    To: input.to,
    From: from,
  });
  if (voiceUrl) {
    body.set("Url", voiceUrl);
  } else {
    // A fixed message: Twilio fetches this TwiML and reads it aloud.
    body.set(
      "Twiml",
      `<?xml version="1.0" encoding="UTF-8"?><Response><Say>${escapeXml(
        input.message!,
      )}</Say></Response>`,
    );
  }

  const response = await fetchImpl(
    `https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    },
  );
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `twilio_call_failed: ${response.status} ${detail.slice(0, 200)}`,
    );
  }
  const data = (await response.json()) as TwilioCallResponse;
  return {
    callSid: data.sid ?? "",
    status: data.status ?? "queued",
    from: data.from ?? from,
    to: data.to ?? input.to,
    mode,
  };
}

function escapeXml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * The bot tool definition. It is only returned by the catalog when Twilio is
 * configured, so an unconfigured deployment never sees a phone tool and never
 * places a call.
 */
export function phoneToolDefinition(): ToolDefinition<
  PhoneCallInput,
  PhoneCallResult
> {
  return {
    id: "phone.call",
    title: "Telefonanruf",
    summary:
      "Ein ausgehender Telefonanruf an eine Nummer (Sprachanruf oder vorgesprochene Nachricht).",
    trust: "builtin",
    effect: "external",
    risk: "high",
    arms: ["general"],
    inputSchema: phoneCallSchema,
    run: (input) => placePhoneCall(input),
  };
}
