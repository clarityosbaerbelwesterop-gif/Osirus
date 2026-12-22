import { OAuthError } from "@/lib/connectors/oauth-client";
import { finishSignIn } from "@/lib/connectors/sign-in";
import { apiIdentity } from "@/lib/product/api";
import { enforceRateLimit } from "@/lib/security/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The person is back from a service's sign-in page. Always ends on the
 * connections page, which says what came of it; the code in this address
 * goes no further.
 */
export async function GET(request: Request) {
  const { origin, searchParams } = new URL(request.url);
  const to = (path: string) =>
    new Response(null, {
      status: 303,
      headers: {
        Location: new URL(path, origin).toString(),
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  const identity = await apiIdentity();
  if (!identity) return to("/auth/sign-in");
  try {
    await enforceRateLimit({
      subject: `user:${identity.userId}`,
      route: "mcp.sign-in.callback",
      limit: 20,
    });
    const { serverId, works } = await finishSignIn(identity, {
      state: searchParams.get("state"),
      code: searchParams.get("code"),
      error: searchParams.get("error"),
      iss: searchParams.get("iss"),
    });
    return to(
      `/app/connections?${works ? "connected" : "unanswered"}=${serverId}`,
    );
  } catch (error) {
    const code = error instanceof OAuthError ? error.code : "failed";
    // The class alone: what a service wrote stays out of the log.
    if (code !== "denied")
      console.warn(
        JSON.stringify({
          event: "mcp.sign_in_failed",
          code,
          error: error instanceof Error ? error.name : "unknown",
        }),
      );
    return to(`/app/connections?signin=${code}`);
  }
}
