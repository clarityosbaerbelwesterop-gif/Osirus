import { z } from "zod";
import { CHANNEL_LIMITS } from "./channel-types";
import { oneLine, plainText } from "./input";

// What the channel routes accept, brought into the form it is stored in.

/**
 * A message as it is stored. Composed letters, so that a name typed on a Mac
 * is the name in the team; and something in it that can be seen.
 */
const message = z
  .string()
  .transform((value) => plainText(value).normalize("NFC"))
  .pipe(
    z
      .string()
      .max(CHANNEL_LIMITS.message)
      .regex(/[^\p{C}\p{Z}]/u),
  );

const channelFields = {
  name: oneLine(1, CHANNEL_LIMITS.name),
  purpose: oneLine(0, CHANNEL_LIMITS.purpose),
};

export const createChannelSchema = z.object({
  name: channelFields.name,
  purpose: channelFields.purpose.default(""),
});

export const changeChannelSchema = z
  .object({ ...channelFields, archived: z.boolean() })
  .partial()
  .refine((change) => Object.values(change).some((one) => one !== undefined));

export const postMessageSchema = z.object({
  /** Made up by the page: sent twice, the message is stored once. */
  key: z.uuid(),
  body: message,
  threadId: z.uuid().nullable().default(null),
});

export const editMessageSchema = z.object({ body: message });

const position = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const readSchema = z.object({
  to: position,
  threadId: z.uuid().nullable().default(null),
});

/** What came after this place is to be summed up. */
export const recapSchema = z.object({ after: position });

// Out of an address: every value is text there.
const positionText = z
  .string()
  .regex(/^\d{1,15}$/)
  .transform(Number);

export const roomQuery = z.object({
  before: positionText.optional(),
  after: positionText.optional(),
  target: z.uuid().optional(),
});

export const threadQuery = z.object({ before: positionText.optional() });

export const changesQuery = z.object({
  since: positionText,
  channel: z.uuid().optional(),
  all: z.literal("1").optional(),
});

export const searchQuery = z.object({
  q: oneLine(1, CHANNEL_LIMITS.search),
  before: positionText.optional(),
});

/** What an address asks for, or null when that makes no sense. */
export function queryOf<T extends z.ZodTypeAny>(
  request: Request,
  schema: T,
): z.infer<T> | null {
  const parsed = schema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  return parsed.success ? parsed.data : null;
}
