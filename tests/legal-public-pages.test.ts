import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BILLING_CONFIG } from "../src/lib/billing/config";
import {
  MODEL_SUBPROCESSORS,
  STORAGE_SUBPROCESSORS,
} from "../src/lib/legal/subprocessors";
import { LEGAL_PDFS } from "../scripts/lib/legal-pdfs.mjs";

// The trust pages a review asked for (2026-11-30): public prices, the
// sub-processors, TOM and AVV (also as PDF), help, status and MCP docs.
// They must say what the privacy policy and the billing code say.

vi.mock("next/link", () => ({
  default: (props: {
    href: string;
    children?: ReactNode;
    className?: string;
  }) =>
    createElement(
      "a",
      { href: props.href, className: props.className },
      props.children,
    ),
}));

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const privacy = read("src/app/legal/privacy/page.tsx").replace(/\s+/g, " ");

describe("the sub-processor list", () => {
  it("names only companies the privacy policy names", () => {
    const names = [...STORAGE_SUBPROCESSORS, ...MODEL_SUBPROCESSORS].flatMap(
      (row) =>
        row.name
          .replace(/ \(.*\)$/, "")
          .split(/, (?!Inc\.|LLC|Ltd\.)/)
          .map((name) => name.trim()),
    );
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) {
      const short = name.replace(/, (Inc\.|LLC)$/, "").replace(/ B\.V\.$/, "");
      expect(privacy, name).toContain(short);
    }
  });

  it("says where data is stored and where requests go, without overclaiming", async () => {
    const { default: Page } =
      await import("../src/app/legal/unterauftragsverarbeiter/page");
    const html = renderToStaticMarkup(createElement(Page));
    expect(html).toContain("Gespeichert wird in Frankfurt (EU)");
    expect(html).toMatch(/meist in den USA/);
    // No claim of zero data retention the contracts do not give.
    expect(html).toContain(
      "Zero Data Retention) hat Osirus mit den Modellanbietern derzeit nicht",
    );
    expect(html).toContain("Stripe");
    expect(html).not.toMatch(/bleiben in der EU/);
  });
});

describe("the pricing page", () => {
  it("shows every plan at its billing price, names Stripe and the tax note", async () => {
    const { default: Page } = await import("../src/app/preise/page");
    const html = renderToStaticMarkup(createElement(Page));
    for (const plan of ["pro", "developer", "ultra_100", "ultra_200"] as const)
      expect(html).toContain(`${BILLING_CONFIG.plans[plan].monthlyPriceEur} €`);
    expect(html).toContain("0 €");
    expect(html).toContain("Stripe");
    expect(html).toContain("§ 19 UStG");
    expect(html).toContain(
      `ersten ${BILLING_CONFIG.proTrialDays} Tage kostenlos`,
    );
    // Usage relative to Pro, from the same budgets the quota enforces.
    expect(html).toMatch(/2,5×/);
    expect(html).toMatch(/10×/);
    expect(html).toContain("nie mehr als den Monatspreis");
    expect(html).toContain('"@type":"Offer"');
  });
});

describe("the help centre", () => {
  it("answers the open questions, marked up for search", async () => {
    const { default: Page } = await import("../src/app/hilfe/page");
    const html = renderToStaticMarkup(createElement(Page));
    for (const id of [
      "anbieter",
      "modelle",
      "alter",
      "kontingent",
      "zahlung",
      "kuendigen",
      "daten",
      "mcp",
      "nutzungsrechte",
    ])
      expect(html).toContain(`id="${id}"`);
    expect(html).toContain('"@type":"FAQPage"');
  });
});

// Owner rule 2026-12-04/05: the bots' workspace is a sleeping Linux sandbox,
// so public copy must not oversell it. Owner's decision 2026-12-06: on paid
// plans it is a real cloud computer with the whole internet; the free plan
// keeps PyPI/npm. Copy may say "Cloud-Computer" only together with those
// limits, and the trailer (recorded on a free test account) not at all.
describe("public copy about the bots' workspace stays honest", () => {
  it("names the cloud computer only with its limits, and never in the trailer", async () => {
    const pricing = renderToStaticMarkup(
      createElement((await import("../src/app/preise/page")).default),
    );
    const help = renderToStaticMarkup(
      createElement((await import("../src/app/hilfe/page")).default),
    );
    expect(pricing).toMatch(
      /in den bezahlten Plänen ein Cloud-Computer mit Internetzugang/,
    );
    expect(help).toMatch(/schläft, bis ein Befehl sie weckt/);
    expect(help).toMatch(
      /In den bezahlten Plänen ist es ein Cloud-Computer mit vollem Internetzugang/,
    );
    expect(help).toMatch(
      /Im Free-Plan erreicht die Umgebung nur die Paketquellen PyPI und npm/,
    );
    expect(read("public/trailer/osirus-trailer.de.vtt")).not.toMatch(
      /Cloud-Computer/i,
    );
    expect(read("e2e-trailer/trailer.spec.ts")).not.toMatch(/Cloud-Computer/i);
  });
});

describe("AVV, TOM and the published documents", () => {
  it("are current and no longer mention the Rouge Agent", () => {
    for (const file of ["avv-vorlage.md", "tom.md"]) {
      const text = read(`docs/dsgvo/${file}`);
      expect(text, file).toMatch(/Stand:? 30\. November 2026/);
      expect(text, file).not.toContain("Rouge Agent");
    }
  });

  it("are offered as PDFs that match today's text", () => {
    const manifest = JSON.parse(
      read("public/legal/pdf-manifest.json"),
    ) as Record<string, { sha256: string }>;
    for (const doc of LEGAL_PDFS) {
      const file = path.join(root, "public", "legal", doc.pdf);
      expect(existsSync(file), doc.pdf).toBe(true);
      expect(readFileSync(file).subarray(0, 5).toString()).toBe("%PDF-");
      const hash = createHash("sha256");
      for (const source of doc.sources)
        hash.update(readFileSync(path.join(root, source)));
      // A changed page needs a new PDF: node scripts/legal-pdfs.mjs
      expect(manifest[doc.pdf]?.sha256, `${doc.pdf} is stale`).toBe(
        hash.digest("hex"),
      );
    }
  });
});

describe("search", () => {
  it("lists the new public pages and lets crawlers reach them", async () => {
    const { default: sitemap } = await import("../src/app/sitemap");
    const urls = sitemap().map((entry) => new URL(entry.url).pathname);
    for (const page of [
      "/preise",
      "/hilfe",
      "/status",
      "/docs/mcp",
      "/legal/unterauftragsverarbeiter",
      "/legal/toms",
      "/legal/avv",
    ])
      expect(urls).toContain(page);
  });
});
