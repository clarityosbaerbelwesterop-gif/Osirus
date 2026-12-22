import { z } from "zod";
import { reviewMcpTools } from "@/lib/connectors/mcp-store";
import { guardWrite, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const params = z.object({ serverId: z.string().uuid() });
const schema = z.object({
  tools: z
    .array(
      z.object({
        id: z.string().uuid(),
        use: z.enum(["off", "asks", "reads"]),
        seen: z.string().max(200).nullable(),
      }),
    )
    .min(1)
    .max(256),
});

/** What this person decided for the tools of a server, all at once. */
export async function PUT(
  request: Request,
  context: { params: Promise<{ serverId: string }> },
) {
  const parsed = params.safeParse(await context.params);
  if (!parsed.success) return json({ error: "invalid_id" }, 400);
  const guard = await guardWrite(request, {
    schema,
    route: "mcp.tools",
    limit: 60,
    maxBytes: 64 * 1024,
  });
  if (!guard.ok) return guard.response;
  const saved = await reviewMcpTools(
    guard.identity,
    parsed.data.serverId,
    guard.body.tools,
  );
  return saved ? json({ ok: true }) : json({ error: "changed" }, 409);
}
