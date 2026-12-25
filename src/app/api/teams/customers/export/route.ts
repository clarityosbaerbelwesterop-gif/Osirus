import { attachmentDisposition } from "@/lib/http/attachment";
import { guardRead, json } from "@/lib/product/api";
import { managedTeam } from "@/lib/teams/api";
import {
  exportCsv,
  EXPORTS,
  type ExportList,
} from "@/lib/teams/customer-export";
import { today } from "@/lib/teams/words";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

const isList = (text: string | null): text is ExportList =>
  text !== null && Object.hasOwn(EXPORTS, text);

/**
 * GET ?list=customers | deals | history -- as a file for a spreadsheet. Also
 * while the team is not paid for: what a team wrote down stays its own.
 */
export async function GET(request: Request) {
  const guard = await guardRead({
    route: "teams.customers.export",
    limit: 10,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await managedTeam(userId);
  if (!found.ok) return found.response;
  const list = new URL(request.url).searchParams.get("list");
  if (!isList(list)) return json({ error: "invalid_request" }, 400);
  const pieces = exportCsv(userId, found.team.id, list);
  return new Response(await streamed(pieces), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": attachmentDisposition(
        `${EXPORTS[list]}-${today()}.csv`,
      ),
      "Cache-Control": "no-store",
    },
  });
}

/** Sent while it is written. What fails halfway is no file, not a short one. */
async function streamed(pieces: AsyncGenerator<string>) {
  const encoder = new TextEncoder();
  // The first piece before the answer: an error is still an answer then.
  let next = await pieces.next();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (next.done) return controller.close();
      controller.enqueue(encoder.encode(next.value));
      next = await pieces.next();
    },
    async cancel() {
      await pieces.return(undefined);
    },
  });
}
