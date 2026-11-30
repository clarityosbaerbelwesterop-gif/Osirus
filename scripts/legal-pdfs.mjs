// Renders the public legal documents as PDFs (public/legal/*.pdf) from the
// running site, and writes public/legal/pdf-manifest.json with a hash of
// each document's source, so a test notices a page that changed while its
// PDF did not. Run after `npm run build`:
//
//   npm run start -- --hostname 127.0.0.1 &   (OSIRUS_UI_FIXTURES not needed)
//   node scripts/legal-pdfs.mjs [http://127.0.0.1:3000]
//
// Chromium: PLAYWRIGHT_CHROMIUM_EXECUTABLE, as in playwright.config.ts.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";
import { LEGAL_PDFS } from "./lib/legal-pdfs.mjs";

const base = process.argv[2] ?? "http://127.0.0.1:3000";
const root = process.cwd();
const out = path.join(root, "public", "legal");
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
    : {}),
});
const manifest = {};
try {
  const context = await browser.newContext({ colorScheme: "light" });
  // The cookie banner stays out of the documents.
  await context.addCookies([
    { name: "osirus-consent", value: "necessary", url: base },
  ]);
  const page = await context.newPage();
  for (const doc of LEGAL_PDFS) {
    const response = await page.goto(new URL(doc.page, base).toString(), {
      waitUntil: "networkidle",
    });
    if (!response?.ok())
      throw new Error(`${doc.page}: HTTP ${response?.status() ?? "none"}`);
    await page.emulateMedia({ media: "print" });
    await page.pdf({
      path: path.join(out, doc.pdf),
      format: "A4",
      printBackground: false,
      margin: { top: "18mm", bottom: "18mm", left: "16mm", right: "16mm" },
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate:
        '<div style="width:100%;font-size:8px;color:#666;padding:0 16mm;display:flex;justify-content:space-between"><span>Osirus · ClarityCompassAI · osirus-ai.com</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>',
    });
    const hash = createHash("sha256");
    for (const source of doc.sources)
      hash.update(readFileSync(path.join(root, source)));
    manifest[doc.pdf] = {
      page: doc.page,
      sources: doc.sources,
      sha256: hash.digest("hex"),
    };
    console.log(`${doc.pdf} from ${doc.page}`);
  }
} finally {
  await browser.close();
}
writeFileSync(
  path.join(out, "pdf-manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
);
