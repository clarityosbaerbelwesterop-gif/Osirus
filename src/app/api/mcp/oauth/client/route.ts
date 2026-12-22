import { clientDocument } from "@/lib/connectors/sign-in";
import { publicSiteUrl } from "@/app/site-url";

export const dynamic = "force-static";

/**
 * Who Osirus is, for authorization servers that take the address of this
 * document as the client id. Public by design; nothing in it is secret.
 */
export function GET() {
  return Response.json(clientDocument(publicSiteUrl().origin), {
    headers: { "Cache-Control": "public, max-age=3600" },
  });
}
