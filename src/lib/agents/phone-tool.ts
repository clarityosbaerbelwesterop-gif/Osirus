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

/** E.164: "+", then 7 to 15 digits, the first not 0. */
const E164 = /^\+[1-9]\d{6,14}$/;

export const phoneCallSchema = z.object({
  /** E.164 number to call, e.g. "+4930123456". */
  to: z.string().regex(E164, "E.164, zum Beispiel +4930123456"),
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

// Calls run on the platform's Twilio account, and the person who approves a
// call is the person whose bot proposed it -- so the approval protects them,
// not the operator's bill. Review 2026-12-06 (PR #200/#201): any account,
// free plan included, could have its bot dial premium-rate or far-away
// numbers at the operator's cost (toll fraud). Calls now go only to the
// countries the operator allows (TWILIO_ALLOWED_PREFIXES, default DACH),
// never to premium or special-service ranges, only from paid plans (and
// owners), and at most PHONE_CALLS_PER_DAY a day per person.

/** Premium-rate and special-service ranges in DACH: never dialed. */
const BLOCKED_PREFIXES = [
  "+49900", // Mehrwertdienste
  "+49137", // Massenverkehr (Televoting)
  "+49138",
  "+49118", // Auskunftsdienste
  "+49180", // Service-Dienste (shared cost)
  "+49700", // persönliche Rufnummern
  "+4912", // innovative Dienste
  "+4919", // Online- und Sonderdienste
  "+43900",
  "+43901",
  "+43930",
  "+43931",
  "+43939",
  "+43118",
  "+41900",
  "+41901",
  "+41906",
];

export const PHONE_CALLS_PER_DAY = 10;

/** The countries a bot may call ("+49,+43,+41" unless the operator says otherwise). */
export function allowedCallPrefixes() {
  return (process.env.TWILIO_ALLOWED_PREFIXES ?? "+49,+43,+41")
    .split(",")
    .map((prefix) => prefix.trim())
    .filter((prefix) => /^\+[1-9]\d{0,3}$/.test(prefix));
}

/** Why a number is not called, or null when it may be (pure). */
export function phoneNumberRefusal(to: string): string | null {
  if (!E164.test(to))
    return "Die Nummer bitte im internationalen Format, zum Beispiel +4930123456.";
  if (!allowedCallPrefixes().some((prefix) => to.startsWith(prefix)))
    return "Anrufe gehen nur an Nummern in den freigeschalteten Ländern (Deutschland, Österreich, Schweiz).";
  if (BLOCKED_PREFIXES.some((prefix) => to.startsWith(prefix)))
    return "Sonder- und Mehrwertnummern werden nicht angerufen.";
  return null;
}

/**
 * Who may place a call, checked right before dialing: a paid plan or an
 * owner, at most PHONE_CALLS_PER_DAY in 24 hours (owners excepted), and at
 * most two a minute for everyone. Throws a German message otherwise.
 */
export async function phoneCallGuard(identity: { userId: string }) {
  const { isOwnerUser } = await import("../gateway/owners");
  const owner = await isOwnerUser(identity.userId);
  const subject = `user:${identity.userId}`;
  if (!owner) {
    const [{ currentSubscription }, { BILLING_CONFIG }] = await Promise.all([
      import("../billing/store"),
      import("../billing/config"),
    ]);
    const subscription = await currentSubscription(identity.userId);
    if (
      !subscription ||
      !BILLING_CONFIG.entitledStatuses.includes(subscription.status)
    )
      throw new Error(
        "Telefonanrufe gibt es in den bezahlten Plänen. Im Free-Plan ruft der Bot nicht an.",
      );
    const { querySystem } = await import("../db/client");
    const rows = await querySystem<{ calls: string | number | null }>(
      `select coalesce(sum(request_count), 0) as calls
         from osirus.request_rate_limits
        where subject = $1 and route = 'phone.call'
          and window_started_at > now() - interval '24 hours'`,
      [subject],
    );
    if (Number(rows[0]?.calls ?? 0) >= PHONE_CALLS_PER_DAY)
      throw new Error(
        `Höchstens ${PHONE_CALLS_PER_DAY} Anrufe in 24 Stunden. Später wieder möglich.`,
      );
  }
  const { enforceRateLimit } = await import("../security/rate-limit");
  try {
    await enforceRateLimit({ subject, route: "phone.call", limit: 2 });
  } catch {
    throw new Error(
      "Höchstens zwei Anrufe in der Minute. Gleich wieder möglich.",
    );
  }
}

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
  const refusal = phoneNumberRefusal(input.to);
  if (refusal) throw new Error(refusal);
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
export function phoneToolDefinition(
  options: {
    /** Checked right before dialing: plan, daily and per-minute limits. */
    guard?: () => Promise<void>;
  } = {},
): ToolDefinition<PhoneCallInput, PhoneCallResult> {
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
    run: async (input) => {
      await options.guard?.();
      return placePhoneCall(input);
    },
  };
}
