import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canonicalHostRedirects } from "../src/lib/http/canonical-host";

describe("canonical host redirects", () => {
  it("sends www and plain HTTP to the HTTPS apex and keeps the path", () => {
    const rules = canonicalHostRedirects();
    expect(rules.every((rule) => rule.permanent)).toBe(true);
    expect(rules.map((rule) => rule.destination)).toEqual([
      "https://osirus-ai.com/:path*",
      "https://osirus-ai.com/:path*",
    ]);
    expect(rules[0]?.has).toEqual([
      { type: "host", value: "www.osirus-ai.com" },
    ]);
    expect(rules[1]?.has).toEqual([
      { type: "host", value: "osirus-ai.com" },
      { type: "header", key: "x-forwarded-proto", value: "http" },
    ]);
    const vercel = JSON.parse(
      readFileSync(`${process.cwd()}/vercel.json`, "utf8"),
    ) as { redirects: typeof rules };
    expect(vercel.redirects).toEqual(rules);
  });
});
