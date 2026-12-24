import type { Metadata, Route } from "next";
import Link from "next/link";
import { postsNewestFirst } from "./posts";
import { PostList } from "./render";

export const metadata: Metadata = {
  title: "Blog",
  description:
    "Was Osirus kann und wie es funktioniert: Agents, Code, Bots, Freigaben und eigene Schlüssel, Schritt für Schritt erklärt.",
  alternates: { canonical: "/hilfe/blog" },
};

export default function BlogIndexPage() {
  return (
    <article className="legal-body blog" lang="de">
      <p className="blog-crumb">
        <Link href={"/hilfe" as Route}>Hilfe</Link>
      </p>
      <h1>Blog</h1>
      <p className="security-lede">
        Was Osirus kann und wie es funktioniert. Jeder Beitrag erklärt eine
        Funktion: wofür sie gedacht ist, wie du sie einrichtest und worauf du
        dich dabei verlassen kannst.
      </p>
      <PostList posts={postsNewestFirst()} headingLevel={2} />
    </article>
  );
}
