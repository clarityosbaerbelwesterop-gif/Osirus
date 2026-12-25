import { isUuid } from "@/lib/gateway/threads";
import { guardRead, guardWrite, json } from "@/lib/product/api";
import { callersTeam, refuse, workingTeam } from "@/lib/teams/api";
import { CUSTOMER_REFUSED } from "@/lib/teams/customer-api";
import { customerHistory, writeEntry } from "@/lib/teams/customer-history";
import { entrySchema, olderEntriesSchema } from "@/lib/teams/customer-input";
import { today } from "@/lib/teams/words";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ customerId: string }> };

/** Older entries of the history, from the last one shown on. */
export async function GET(request: Request, { params }: Context) {
  const guard = await guardRead({ route: "teams.entry.list", limit: 120 });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const { searchParams } = new URL(request.url);
  const before = olderEntriesSchema.safeParse(Object.fromEntries(searchParams));
  if (!before.success) return json({ error: "invalid_request" }, 400);
  const found = await callersTeam(userId);
  if (!found.ok) return found.response;
  const { customerId } = await params;
  if (!isUuid(customerId)) return CUSTOMER_REFUSED.no_customer();
  return json(await customerHistory(userId, customerId, before.data));
}

/** Write down a note, a call, a meeting or an e-mail. */
export async function POST(request: Request, { params }: Context) {
  const guard = await guardWrite(request, {
    schema: entrySchema,
    route: "teams.entry.create",
    limit: 60,
    maxBytes: 40_000,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await workingTeam(userId);
  if (!found.ok) return found.response;
  const { customerId } = await params;
  if (!isUuid(customerId)) return CUSTOMER_REFUSED.no_customer();
  if (guard.body.happenedOn > today())
    return refuse(
      400,
      "not_yet",
      "Dieser Tag kommt erst noch. Wähle heute oder einen früheren Tag.",
    );
  const written = await writeEntry(
    userId,
    found.team.id,
    customerId,
    guard.body,
  );
  if ("refused" in written) return CUSTOMER_REFUSED[written.refused]();
  return json({ entry: { id: written.id } }, 201);
}
