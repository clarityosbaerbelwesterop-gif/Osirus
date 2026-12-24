import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { OPERATOR } from "../../../legal/operator";
import { absoluteUrl } from "../../../site-url";
import { plainText, POSTS, postBySlug, type Post } from "../posts";
import { BlockView, PostList, PostMeta } from "../render";

// Only the articles that exist; any other address is the not-found page.
export const dynamicParams = false;

export function generateStaticParams() {
  return POSTS.map((post) => ({ slug: post.slug }));
}

export async function generateMetadata(props: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const post = postBySlug((await props.params).slug);
  if (!post) return {};
  return {
    title: post.title,
    description: post.summary,
    alternates: { canonical: `/hilfe/blog/${post.slug}` },
    openGraph: {
      type: "article",
      title: post.title,
      description: post.summary,
      publishedTime: post.date,
    },
  };
}

function structuredData(post: Post) {
  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.summary,
    datePublished: post.date,
    dateModified: post.date,
    inLanguage: "de",
    mainEntityOfPage: absoluteUrl(`/hilfe/blog/${post.slug}`),
    author: { "@type": "Organization", name: OPERATOR.name },
    publisher: { "@type": "Organization", name: OPERATOR.name },
    articleSection: post.topic,
    abstract: plainText(post.intro),
  };
}

export default async function BlogPostPage(props: {
  params: Promise<{ slug: string }>;
}) {
  const post = postBySlug((await props.params).slug);
  if (!post) notFound();
  const related = post.related
    .map((slug) => postBySlug(slug))
    .filter((entry): entry is Post => entry !== null);
  return (
    <article className="legal-body blog" lang="de">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(structuredData(post)).replace(/</g, "\\u003c"),
        }}
      />
      <p className="blog-crumb">
        <Link href={"/hilfe" as Route}>Hilfe</Link>
        <span aria-hidden="true"> / </span>
        <Link href={"/hilfe/blog" as Route}>Blog</Link>
      </p>
      <h1>{post.title}</h1>
      <PostMeta post={post} />
      <p className="security-lede">{plainText(post.intro)}</p>
      {post.sections.map((section) => (
        <section key={section.heading}>
          <h2>{section.heading}</h2>
          {section.blocks.map((block, index) => (
            <BlockView key={index} block={block} />
          ))}
        </section>
      ))}
      {related.length > 0 ? (
        <section className="blog-related" aria-label="Weiterlesen">
          <h2>Weiterlesen</h2>
          <PostList posts={related} headingLevel={3} />
        </section>
      ) : null}
    </article>
  );
}
