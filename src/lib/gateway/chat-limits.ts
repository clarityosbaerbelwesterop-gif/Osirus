// Time limits of one chat answer (POST /api/chat/stream, maxDuration 300 s),
// counted from the moment the request came in. Mutable for tests only.

export const CHAT_LIMITS = {
  /**
   * A bot's computer work ends here, so the answer written from its results
   * keeps the rest of the function's time.
   */
  computerEndsAfterMs: 175_000,
  /**
   * The answer stops here and what was written is saved and shown with a
   * note, before the platform ends the function (300 s) and nothing would be
   * saved. Must stay well below the route's maxDuration.
   */
  answerEndsAfterMs: 282_000,
};
