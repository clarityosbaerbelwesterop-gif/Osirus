import { deletion } from "@/lib/teams/customer-api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ entryId: string }> };

/** Take an entry out of a customer's history. */
export async function DELETE(request: Request, { params }: Context) {
  return deletion(request, "entry", (await params).entryId);
}
