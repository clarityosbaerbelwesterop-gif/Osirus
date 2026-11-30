export type LegalPdf = {
  /** The public page the PDF is printed from. */
  page: string;
  /** File name under public/legal. */
  pdf: string;
  /** Files the page is built from (hashed into pdf-manifest.json). */
  sources: string[];
};

export const LEGAL_PDFS: readonly LegalPdf[];
