"use client";

import { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { findMentions, type Nameable } from "@/lib/teams/mentions";
import { textParts } from "../report-text";

// What somebody wrote, set as text: paragraphs, lists, links, code. Raw HTML
// stays text and a picture becomes a link, so reading fetches nothing.

/** A part of a text as remark hands it on; only what is needed here. */
type Part = {
  type: string;
  value?: string;
  children?: Part[];
  data?: { hName: string; hProperties: Record<string, unknown> };
};

/** A line break where somebody pressed Enter: a chat, not a manuscript. */
const lines = (value: string): Part[] =>
  value
    .split("\n")
    .flatMap((line, index) => [
      ...(index ? [{ type: "break" }] : []),
      ...(line ? [{ type: "text", value: line }] : []),
    ]);

function marked(value: string, people: readonly Nameable[], me: string) {
  const parts: Part[] = [];
  let at = 0;
  for (const { start, end, mention } of findMentions(value, people)) {
    parts.push(...lines(value.slice(at, start)));
    parts.push({
      type: "mention",
      data: {
        hName: "span",
        hProperties: {
          className:
            mention.kind === "person" && mention.userIds.includes(me)
              ? "channel-mention channel-mention-me"
              : "channel-mention",
        },
      },
      children: [{ type: "text", value: value.slice(start, end) }],
    });
    at = end;
  }
  return [...parts, ...lines(value.slice(at))];
}

/** Code has no children, so names in it are left alone. */
function walk(part: Part, set: (value: string) => Part[]) {
  if (!part.children || part.type === "link") return;
  part.children = part.children.flatMap((child) => {
    if (child.type === "text") return set(child.value ?? "");
    walk(child, set);
    return [child];
  });
}

/** The people of the team, and which of them is reading. */
export type Names = { people: readonly Nameable[]; me: string };

const chatText =
  ({ people, me }: Names) =>
  (tree: Part) =>
    walk(tree, (value) => marked(value, people, me));

const NOBODY: Names = { people: [], me: "" };

export const MessageText = memo(function MessageText({
  text,
  names = NOBODY,
}: {
  text: string;
  /** Whose names are marked as mentions; none in what the AI writes. */
  names?: Names;
}) {
  return (
    <div className="md channel-text">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, [chatText, names]]}
        components={textParts}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});
