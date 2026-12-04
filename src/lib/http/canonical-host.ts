// The public site is the HTTPS apex. www and plain HTTP are aliases.
// permanent: true is a 308, so the method and the query string stay.
// /legal/eula is not here: that page redirects to /legal/terms#nutzungsrechte
// and must keep doing so.

export const CANONICAL_ORIGIN = "https://osirus-ai.com";

export function canonicalHostRedirects() {
  return [
    {
      source: "/:path*",
      has: [{ type: "host" as const, value: "www.osirus-ai.com" }],
      destination: `${CANONICAL_ORIGIN}/:path*`,
      permanent: true as const,
    },
    {
      source: "/:path*",
      has: [
        { type: "host" as const, value: "osirus-ai.com" },
        {
          type: "header" as const,
          key: "x-forwarded-proto",
          value: "http",
        },
      ],
      destination: `${CANONICAL_ORIGIN}/:path*`,
      permanent: true as const,
    },
  ];
}
