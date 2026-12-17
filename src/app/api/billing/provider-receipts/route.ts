import { z } from "zod";
import { recordReceipt } from "@/lib/billing/provider-funding";
import { isOwnerUser } from "@/lib/gateway/owners";
import { guardWrite, json } from "@/lib/product/api";

const schema = z
  .object({
    provider: z.enum(["openrouter", "unorouter"]),
    receipt: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9._/-]{1,100}$/),
    amountCents: z.number().int().positive().max(2147483647),
  })
  .strict();

export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema,
    route: "billing.provider-receipts",
    limit: 12,
    maxBytes: 1024,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  if (!(await isOwnerUser(userId))) return json({ error: "forbidden" }, 403);
  const recorded = await recordReceipt({ ...guard.body, userId });
  return recorded
    ? json({ recorded }, 201)
    : json({ error: "receipt_conflict" }, 409);
}
