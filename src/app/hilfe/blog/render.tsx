import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { germanDate, readingMinutes, type Block, type Post } from "./posts";

const MARK = /\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*/g;

/** Inline text with its links and on-screen names. */
export function Inline({ text }: { text: string }): ReactNode {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(MARK)) {
    const start = match.index ?? 0;
    if (start > last) parts.push(text.slice(last, start));
    if (match[1] !== undefined) {
      const href = match[2];
      parts.push(
        href.startsWith("/") ? (
          <Link key={start} href={href as Route}>
            {match[1]}
          </Link>
        ) : (
          <a key={start} href={href} rel="noreferrer">
            {match[1]}
          </a>
        ),
      );
    } else {
      parts.push(<strong key={start}>{match[3]}</strong>);
    }
    last = start + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

export function BlockView({ block }: { block: Block }) {
  if ("p" in block)
    return (
      <p>
        <Inline text={block.p} />
      </p>
    );
  if ("note" in block)
    return (
      <p className="blog-note">
        <Inline text={block.note} />
      </p>
    );
  if ("steps" in block)
    return (
      <ol className="docs-steps">
        {block.steps.map((step) => (
          <li key={step}>
            <Inline text={step} />
          </li>
        ))}
      </ol>
    );
  return (
    <ul>
      {block.list.map((item) => (
        <li key={item}>
          <Inline text={item} />
        </li>
      ))}
    </ul>
  );
}

/** Topic, date, reading time and who can use it, in one quiet line. */
export function PostMeta({ post }: { post: Post }) {
  return (
    <p className="blog-meta">
      <span>{post.topic}</span>
      <time dateTime={post.date}>{germanDate(post.date)}</time>
      <span>{readingMinutes(post)} Min. Lesezeit</span>
      <span>{post.plans}</span>
    </p>
  );
}

/** A list of articles: title, what it answers, and the quiet line. */
export function PostList({
  posts,
  headingLevel,
}: {
  posts: Post[];
  headingLevel: 2 | 3;
}) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <ul className="blog-list">
      {posts.map((post) => (
        <li key={post.slug}>
          <Heading>
            <Link href={`/hilfe/blog/${post.slug}` as Route}>{post.title}</Link>
          </Heading>
          <p>{post.summary}</p>
          <PostMeta post={post} />
        </li>
      ))}
    </ul>
  );
}
