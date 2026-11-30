// The public legal documents that are also offered as PDF, and the source
// files each one is built from (tests/legal-public-pages.test.ts checks the
// PDFs against these).
export const LEGAL_PDFS = [
  {
    page: "/legal/avv",
    pdf: "avv.pdf",
    sources: ["docs/dsgvo/avv-vorlage.md"],
  },
  {
    page: "/legal/toms",
    pdf: "toms.pdf",
    sources: ["docs/dsgvo/tom.md"],
  },
  {
    page: "/legal/unterauftragsverarbeiter",
    pdf: "unterauftragsverarbeiter.pdf",
    sources: [
      "src/lib/legal/subprocessors.ts",
      "src/app/legal/unterauftragsverarbeiter/page.tsx",
    ],
  },
];
