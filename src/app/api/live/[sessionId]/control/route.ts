import { z } from "zod";
import { sessionWrite } from "@/lib/live/routes";
import { takeOver } from "@/lib/live/service";
import { giveBack, viewOf } from "@/lib/live/store";
import { json } from "@/lib/product/api";
import { resolveSandbox } from "@/lib/sandbox";

export const maxDuration = 60;

const schema = z.strictObject({ holder: z.enum(["person", "osirus"]) });

/** Who holds the controls: "Ich übernehme" and "Weiter mit Osirus". */
export const POST = sessionWrite(
  { schema, route: "live:control", limit: 30 },
  async ({ identity, id, body }) => {
    if (body.holder === "person") {
      const taken = await takeOver(identity, await resolveSandbox(), id);
      return taken ? json(taken) : null;
    }
    const row = await giveBack(identity, id);
    return row ? json({ session: viewOf(row), frame: null }) : null;
  },
);
