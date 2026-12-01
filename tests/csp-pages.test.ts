import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Every page answers with a per-request CSP whose script-src allows only
// scripts carrying that request's nonce ('strict-dynamic'). A page rendered
// once at build time has no nonce on its scripts, so none of them run.
// Live 2026-12-01: /preise, /hilfe, /docs/mcp and three legal pages were
// "force-static"; their HTML carried no nonce while the CSP demanded one,
// and they ignored the theme cookie too.

const APP = path.join(process.cwd(), "src/app");

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return pages(full);
    return /^page\.tsx?$/.test(entry) ? [full] : [];
  });
}

describe("pages under the nonce CSP", () => {
  it("are never prerendered without a nonce", () => {
    const forced = pages(APP).filter((file) =>
      /export const dynamic\s*=\s*["']force-static["']/.test(
        readFileSync(file, "utf8"),
      ),
    );
    expect(forced.map((file) => path.relative(APP, file))).toEqual([]);
  });

  it("include the public pages added for the trust review", () => {
    const found = pages(APP).map((file) => path.relative(APP, file));
    for (const page of [
      "preise/page.tsx",
      "hilfe/page.tsx",
      "docs/mcp/page.tsx",
      "legal/avv/page.tsx",
    ])
      expect(found).toContain(page);
  });
});
