import { z } from "zod";
import { guardWrite, json } from "@/lib/product/api";
import { desktop, desktopSchema, desktopName } from "@/lib/agents/desktop";
import { getAgent } from "@/lib/agents/store";
import { computerNetworkFor } from "@/lib/agents/computer-network";
import { resolveSandbox } from "@/lib/sandbox";
export const maxDuration = 150;
export async function POST(
  request: Request,
  context: { params: Promise<{ agentId: string }> },
) {
  const guard = await guardWrite(request, {
    schema: desktopSchema,
    route: "desktop.action",
    limit: 100,
    maxBytes: 8192,
  });
  if (!guard.ok) return guard.response;
  const { identity, body } = guard,
    id = (await context.params).agentId;
  if (!z.string().uuid().safeParse(id).success) return json({}, 400);
  const bot = await getAgent(identity, id);
  if (!bot) return json({}, 404);
  if (
    body.action !== "stop" &&
    (bot.status !== "active" ||
      (await computerNetworkFor(identity)) !== "internet")
  )
    return json({}, 403);
  try {
    const result = await desktop(
      await resolveSandbox(),
      desktopName(identity.userId, identity.workspaceId, id),
      body,
      request.signal,
    );
    return json(result);
  } catch {
    return json(
      {
        message:
          "Browser gerade nicht erreichbar. Prüfe die Adresse oder aktualisiere die Ansicht.",
      },
      503,
    );
  }
}
