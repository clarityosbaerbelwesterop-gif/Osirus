import { z } from "zod";
import {
  setMcpToolEnabled,
  setMcpToolReadsOnly,
} from "@/lib/connectors/mcp-store";
import { guardWrite, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const params = z.object({
  serverId: z.string().uuid(),
  toolId: z.string().uuid(),
});
const patchSchema = z.union([
  z.object({ enabled: z.boolean() }),
  z.object({ readsOnly: z.boolean() }),
]);

/**
 * Allow or stop one reviewed tool (allowing records the reviewer), or
 * confirm that an allowed tool only reads, so bots may call it on their own.
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ serverId: string; toolId: string }> },
) {
  const parsed = params.safeParse(await context.params);
  if (!parsed.success) return json({ error: "invalid_id" }, 400);
  const guard = await guardWrite(request, {
    schema: patchSchema,
    route: "mcp.tool",
    limit: 120,
    maxBytes: 1024,
  });
  if (!guard.ok) return guard.response;
  const body = guard.body;
  if ("readsOnly" in body) {
    const confirmed = await setMcpToolReadsOnly(guard.identity, {
      serverId: parsed.data.serverId,
      toolId: parsed.data.toolId,
      readsOnly: body.readsOnly,
    });
    return confirmed
      ? json({ ok: true })
      : json(
          {
            error: "not_enabled",
            message: "Gib das Werkzeug zuerst frei.",
          },
          409,
        );
  }
  const updated = await setMcpToolEnabled(guard.identity, {
    serverId: parsed.data.serverId,
    toolId: parsed.data.toolId,
    enabled: body.enabled,
  });
  return updated ? json({ ok: true }) : json({ error: "not_found" }, 404);
}
