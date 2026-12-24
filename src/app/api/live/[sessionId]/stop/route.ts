import { z } from "zod";
import { sessionWrite } from "@/lib/live/routes";
import { stopSession } from "@/lib/live/service";
import { viewOf } from "@/lib/live/store";
import { json } from "@/lib/product/api";
import { resolveSandbox } from "@/lib/sandbox";

export const maxDuration = 60;

/** Ends the session and removes its computer. */
export const POST = sessionWrite(
  { schema: z.strictObject({}), route: "live:stop", limit: 30 },
  async ({ identity, id }) => {
    const row = await stopSession(identity, await resolveSandbox(), id);
    return row ? json({ session: viewOf(row) }) : null;
  },
);
