import { z } from "zod";
import { getAgent } from "@/lib/agents/store";
import { attachmentDisposition } from "@/lib/http/attachment";
import { guardRead, json } from "@/lib/product/api";
import { resolveSandbox } from "@/lib/sandbox";
import { isSafeRelativePath } from "@/lib/sandbox/driver";
import { sandboxErrorSummary } from "@/lib/sandbox/error-summary";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

// One file the bot's cloud computer produced, for download. The file is
// read out of the bot's working folder on the machine itself (never from a
// path the caller names outside it), so what a bot built is handed over as
// the artifact the answer promised.

const schema = z
  .string()
  .min(1)
  .max(400)
  .refine((value) => isSafeRelativePath(value), "path leaves the work folder");

export async function GET(
  request: Request,
  context: { params: Promise<{ agentId: string }> },
) {
  const { agentId } = await context.params;
  if (!z.string().uuid().safeParse(agentId).success)
    return json({ error: "invalid_request" }, 400);
  const guard = await guardRead({
    route: "agents.computer.file",
    limit: 120,
  });
  if (!guard.ok) return guard.response;
  const raw = new URL(request.url).searchParams.get("path");
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return json({ error: "invalid_request" }, 400);
  const bot = await getAgent(guard.identity, agentId);
  if (!bot) return json({ error: "not_found" }, 404);
  const driver = await resolveSandbox();
  if (!driver.availability().configured)
    return json(
      {
        error: "computer_unavailable",
        message: "Der Arbeitsbereich ist gerade nicht verfügbar.",
      },
      503,
    );
  try {
    const { openComputer } = await import("@/lib/agents/bot-computer");
    const { computerName } = await import("@/lib/agents/bot-computer-plan");
    const { databaseComputerFiles } =
      await import("@/lib/agents/bot-computer-files");
    const machine = await openComputer(
      driver,
      computerName(guard.identity.workspaceId, bot.id),
      request.signal,
      databaseComputerFiles(guard.identity, bot.id),
    );
    // The file lives in the working folder; the path is relative to it and
    // cannot escape it (no absolute paths, no "..", no control characters).
    const path = `work/${parsed.data}`;
    const content = machine.readBytes
      ? await machine.readBytes(path)
      : await machine.readFile(path);
    if (content === null) return json({ error: "file_not_found" }, 404);
    const name = parsed.data.split("/").at(-1) ?? "datei";
    return new Response(
      typeof content === "string" ? content : new Uint8Array(content),
      {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": attachmentDisposition(name),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      },
    );
  } catch (error) {
    console.error(
      "agents.computer.file failed",
      JSON.stringify(sandboxErrorSummary(error)),
    );
    return json(
      {
        error: "computer_failed",
        message: "Der Arbeitsbereich hat die Datei nicht ausliefern können.",
      },
      502,
    );
  }
}
