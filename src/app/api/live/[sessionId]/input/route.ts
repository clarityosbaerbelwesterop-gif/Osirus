import { z } from "zod";
import { personSchema } from "@/lib/live/action";
import { sessionWrite } from "@/lib/live/routes";
import { personActs } from "@/lib/live/service";
import { json } from "@/lib/product/api";
import { resolveSandbox } from "@/lib/sandbox";

export const maxDuration = 60;

const schema = z.strictObject({
  input: personSchema,
  /** The picture the page already shows. */
  known: z.string().max(16).optional(),
});

/** One click, key or text of the person who holds the controls. */
export const POST = sessionWrite(
  { schema, route: "live:input", limit: 300 },
  async ({ identity, id, body }) => {
    const done = await personActs(
      identity,
      await resolveSandbox(),
      id,
      body.input,
      body.known,
    );
    if (done.ok) return json(done.answer);
    if (done.reason === "not_found") return json({ error: "not_found" }, 404);
    return json({ error: done.reason }, done.reason === "gone" ? 410 : 409);
  },
);
