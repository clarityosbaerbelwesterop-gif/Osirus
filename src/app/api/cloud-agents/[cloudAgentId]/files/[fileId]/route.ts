import { inWords } from "@/lib/cloud-agents/api";
import { loadCloudAgentFile } from "@/lib/cloud-agents/store";
import { isUuid } from "@/lib/gateway/threads";
import { attachmentDisposition } from "@/lib/http/attachment";
import { guardRead, json } from "@/lib/product/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Downloads a file the agent left behind. Always a download, never a page:
 * an HTML file the agent wrote must not run on Osirus' own address.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ cloudAgentId: string; fileId: string }> },
) {
  const guard = await guardRead({ route: "cloud-agents.files", limit: 60 });
  if (!guard.ok) return inWords(guard.response);
  const { cloudAgentId, fileId } = await context.params;
  const file =
    isUuid(cloudAgentId) && isUuid(fileId)
      ? await loadCloudAgentFile(guard.identity, cloudAgentId, fileId)
      : null;
  if (!file)
    return json(
      {
        error: "not_found",
        message: "Diese Datei gibt es nicht mehr.",
      },
      404,
    );
  return new Response(new Uint8Array(file.content), {
    headers: {
      "Content-Type": file.mediaType,
      "Content-Disposition": attachmentDisposition(
        file.path.split("/").at(-1) ?? file.path,
      ),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
