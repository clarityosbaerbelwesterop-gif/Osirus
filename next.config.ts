import type { NextConfig } from "next";
import { canonicalHostRedirects } from "./src/lib/http/canonical-host";
import { staticContentSecurityPolicy } from "./src/lib/security/csp";
import { trailerVersion } from "./src/app/trailer-version";

const isDevelopment = process.env.NODE_ENV !== "production";
const trailer = trailerVersion();

const config: NextConfig = {
  poweredByHeader: false,
  // The program a Code workspace runs for its file work (lib/coding/
  // workbench.ts), read from disk where runs are worked on.
  outputFileTracingIncludes: {
    "/api/**": ["./native/workbench/dist/workbench"],
  },
  typedRoutes: true,
  // The trailer's files load as ?v=<hash of their content>: a re-recording
  // is a new URL, never mixed with a copy of the old one a browser kept.
  env: { OSIRUS_TRAILER_VERSION: trailer },
  async redirects() {
    return [
      ...canonicalHostRedirects(),
      // English paths people type or link to: the pages are German.
      { source: "/pricing", destination: "/preise", permanent: true },
      { source: "/help", destination: "/hilfe", permanent: true },
      { source: "/login", destination: "/auth/sign-in", permanent: true },
    ];
  },
  async headers() {
    const common = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
      { key: "Cross-Origin-Resource-Policy", value: "same-site" },
      { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
      ...(isDevelopment
        ? []
        : [
            {
              key: "Strict-Transport-Security",
              value: "max-age=31536000; includeSubDomains",
            },
          ]),
      {
        key: "Permissions-Policy",
        value:
          "camera=(self), display-capture=(self), microphone=(self), geolocation=(), payment=()",
      },
    ];

    return [
      { source: "/:path*", headers: common },
      {
        // The trailer under this build's version (src/app/trailer-version.ts):
        // what that URL serves never changes, so browsers keep it for a year
        // without asking again. Any other URL is checked on every request.
        source: "/trailer/:file*",
        has: [{ type: "query", key: "v", value: trailer }],
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        // Everything that is not a page (API routes, build assets, public
        // files). Pages get their policy, with a per-request script nonce,
        // from src/proxy.ts; both come from src/lib/security/csp.ts.
        source:
          "/:path((?:api|_next|\\.well-known)/.*|favicon\\.ico|icon\\.svg|robots\\.txt|sitemap\\.xml)",
        headers: [
          {
            key: "Content-Security-Policy",
            value: staticContentSecurityPolicy(isDevelopment),
          },
        ],
      },
    ];
  },
};

export default config;
