import { readFileSync } from "node:fs";
import path from "node:path";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * A document from docs/dsgvo, rendered as a public page (AVV, TOMs). Read
 * at build time: the pages using it are static, so the file need not ship
 * with a function. Tables scroll inside their box on a phone, the page
 * does not.
 */
export function MarkdownDoc({ file }: { file: string }) {
  const text = readFileSync(
    path.join(process.cwd(), "docs", "dsgvo", file),
    "utf8",
  );
  return (
    <div className="legal-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          table: (props) => (
            <div
              className="legal-table"
              tabIndex={0}
              role="region"
              aria-label="Tabelle"
            >
              <table {...props} />
            </div>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

/** The "Stand: …" date a document states in its first lines. */
export function docUpdated(file: string) {
  const text = readFileSync(
    path.join(process.cwd(), "docs", "dsgvo", file),
    "utf8",
  );
  return /Stand:?\s*(\d{1,2}\.\s*\w+\s*\d{4})/.exec(text)?.[1] ?? null;
}
