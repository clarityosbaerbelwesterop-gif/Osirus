import { z } from "zod";
import { personRetries, personSays, viewOf } from "@/lib/live/store";
import { sessionWrite } from "@/lib/live/routes";
import { json } from "@/lib/product/api";

const schema = z.union([
  z.strictObject({ text: z.string().trim().min(1).max(2000) }),
  /** After a failure: the same once more. */
  z.strictObject({ retry: z.uuid() }),
]);

/** A correction, an answer or a further task; it counts from the next step. */
export const POST = sessionWrite(
  { schema, route: "live:say", limit: 30 },
  async ({ identity, id, body }) => {
    const row =
      "text" in body
        ? await personSays(identity, id, body.text)
        : await personRetries(identity, id, body.retry);
    return row ? json({ session: viewOf(row) }) : null;
  },
);
