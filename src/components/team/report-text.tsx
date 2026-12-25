import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

// A report of the AI, rendered on the server: no script for it reaches the
// browser. As in the chat (components/chat/markdown.tsx) raw HTML stays text,
// and an image becomes a link, so reading a report fetches nothing from
// anywhere.

const outside = {
  target: "_blank",
  rel: "noopener noreferrer nofollow",
} as const;

/** Also for the messages in a channel (channels/message-text.tsx). */
export const textParts: Components = {
  // The page has its own headings above; a report's are all below them.
  h1: ({ children }) => <h4>{children}</h4>,
  h2: ({ children }) => <h4>{children}</h4>,
  h3: ({ children }) => <h4>{children}</h4>,
  h5: ({ children }) => <h4>{children}</h4>,
  h6: ({ children }) => <h4>{children}</h4>,
  a: ({ href, children }) => (
    <a href={href} {...outside}>
      {children}
    </a>
  ),
  img: ({ src, alt }) =>
    typeof src === "string" && src ? (
      <a href={src} {...outside}>
        {alt ? `Bild: ${alt}` : "Bild"}
      </a>
    ) : null,
  pre: ({ children }) => (
    <div className="md-code">
      <pre tabIndex={0}>{children}</pre>
    </div>
  ),
  table: ({ children }) => (
    <div className="md-table" tabIndex={0} role="region" aria-label="Tabelle">
      <table>{children}</table>
    </div>
  ),
};

export function ReportText({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={textParts}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
