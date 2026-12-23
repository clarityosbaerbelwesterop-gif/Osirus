import { ROUTINE_TOPIC, routineQueue } from "@/lib/agents/routine-wake";

export const dynamic = "force-dynamic";

// Throwaway, never merged: sends one delayed message to the routines' topic.
export async function GET() {
  if (process.env.VERCEL_ENV !== "preview")
    return new Response(null, { status: 404 });
  const at = new Date().toISOString();
  const sent = await routineQueue()
    .send(
      ROUTINE_TOPIC,
      { probe: at },
      { delaySeconds: 45, retentionSeconds: 600, idempotencyKey: `probe:${at}` },
    )
    .then((value) => ({ ok: true, value }))
    .catch((error: unknown) => ({ ok: false, error: String(error) }));
  return Response.json({ at, sent });
}
