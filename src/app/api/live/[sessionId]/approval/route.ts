import { z } from "zod";
import { sessionWrite } from "@/lib/live/routes";
import { personDecides, viewOf } from "@/lib/live/store";
import { json } from "@/lib/product/api";

const schema = z.strictObject({ id: z.uuid(), allowed: z.boolean() });

/** Yes or no to exactly the action whose card carries this id. */
export const POST = sessionWrite(
  { schema, route: "live:approval", limit: 30 },
  async ({ identity, id, body }) => {
    const row = await personDecides(identity, id, body.id, body.allowed);
    return row ? json({ session: viewOf(row) }) : null;
  },
);
