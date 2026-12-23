import { AHEAD_SCHEDULE } from "@/lib/agents/routine-wake";

export const dynamic = "force-dynamic";

// Throwaway, never merged: lists this branch's schedules and starts one now.
export async function GET(request: Request) {
  if (process.env.VERCEL_ENV !== "preview")
    return new Response(null, { status: 404 });
  const headers = {
    authorization: `Bearer ${request.headers.get("x-vercel-oidc-token")}`,
  };
  const base = "https://vercel-schedules.com/v1/schedules";
  const listed = await fetch(base, { headers });
  const list = await listed.text();
  const run = await fetch(`${base}/${AHEAD_SCHEDULE}/invoke`, {
    method: "POST",
    headers,
  });
  return Response.json({
    at: new Date().toISOString(),
    by: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7),
    listed: listed.status,
    list: list.slice(0, 900),
    run: run.status,
    answer: (await run.text()).slice(0, 300),
  });
}
