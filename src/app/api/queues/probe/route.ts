import {
  AHEAD_SCHEDULE,
  ROUTINE_TOPIC,
  routineQueue,
} from "@/lib/agents/routine-wake";

export const dynamic = "force-dynamic";

// Throwaway, never merged: makes this branch's schedule, starts it once now,
// and with ?end=1 removes it again.
export async function GET(request: Request) {
  if (process.env.VERCEL_ENV !== "preview")
    return new Response(null, { status: 404 });
  const headers = {
    authorization: `Bearer ${request.headers.get("x-vercel-oidc-token")}`,
    "content-type": "application/json",
  };
  const base = "https://vercel-schedules.com/v1/schedules";
  const call = async (url: string, method: string, body?: unknown) => {
    const answer = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    return `${answer.status} ${(await answer.text()).slice(0, 500)}`;
  };
  const one = `${base}/${AHEAD_SCHEDULE}`;
  console.info(`schedule.probe asked by=${process.env.VERCEL_DEPLOYMENT_ID}`);
  const end = new URL(request.url).searchParams.has("end");
  const steps = end
    ? [await call(one, "DELETE"), await call(base, "GET")]
    : [
        await call(base, "POST", {
          name: AHEAD_SCHEDULE,
          target: { type: "queue", topic: ROUTINE_TOPIC },
          expression: { type: "cron", cron: "0 * * * *" },
        }),
        await call(`${one}/invoke`, "POST"),
        await routineQueue()
          .send(ROUTINE_TOPIC, { name: AHEAD_SCHEDULE, source: "control" })
          .then(
            () => "control sent",
            (error: Error) => `control failed ${error.message}`,
          ),
      ];
  return Response.json({
    at: new Date().toISOString(),
    by: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7),
    steps,
  });
}
