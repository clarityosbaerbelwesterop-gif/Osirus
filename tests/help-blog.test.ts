import { existsSync } from "node:fs";
import path from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  germanDate,
  plainText,
  POSTS,
  postLinks,
  postsNewestFirst,
  postTexts,
  readingMinutes,
  type Post,
} from "../src/app/hilfe/blog/posts";

// The blog under Hilfe (owner's request 2026-12-24): a customer sees what
// exists and how it works. The articles are data, so their promises can be
// checked: every link leads somewhere, every article is reachable, and what
// the page shows is what the data says.

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode }) =>
    createElement("a", { href: props.href }, props.children),
}));

const root = process.cwd();

/** A site path exists when the app has a page file for it. */
function pageExists(sitePath: string) {
  const clean = sitePath.split("#")[0].replace(/\/$/, "");
  return existsSync(path.join(root, "src/app", clean, "page.tsx"));
}

const post = (overrides: Partial<Post>): Post => ({
  slug: "beispiel",
  title: "Beispiel",
  summary: "Ein Satz.",
  date: "2026-01-02",
  topic: "Überblick",
  plans: "In allen Plänen",
  intro: "",
  sections: [],
  related: [],
  ...overrides,
});

describe("the articles", () => {
  it("each has an address of its own, made of lowercase words and hyphens", () => {
    const slugs = POSTS.map((entry) => entry.slug);

    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of slugs) expect(slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it.each(POSTS.map((entry) => [entry.slug, entry] as const))(
    "%s has a real day, a summary that fits a search result, and something to read",
    (_slug, entry) => {
      const day = new Date(`${entry.date}T00:00:00Z`);

      expect(day.toISOString().slice(0, 10)).toBe(entry.date);
      expect(entry.summary.length).toBeGreaterThanOrEqual(80);
      expect(entry.summary.length).toBeLessThanOrEqual(200);
      expect(entry.intro.length).toBeGreaterThan(80);
      expect(entry.sections.length).toBeGreaterThanOrEqual(3);
      for (const section of entry.sections)
        expect(section.blocks.length).toBeGreaterThan(0);
    },
  );

  it.each(POSTS.map((entry) => [entry.slug, entry] as const))(
    "every link in %s leads to a page that exists",
    (_slug, entry) => {
      const articles = new Set(
        POSTS.map((other) => `/hilfe/blog/${other.slug}`),
      );

      for (const target of postLinks(entry)) {
        expect(target.startsWith("/"), `${target} stays on the site`).toBe(
          true,
        );
        expect(
          articles.has(target) || pageExists(target),
          `${target} exists`,
        ).toBe(true);
      }
    },
  );

  it.each(POSTS.map((entry) => [entry.slug, entry] as const))(
    "%s recommends other articles that exist, never itself",
    (_slug, entry) => {
      const slugs = new Set(POSTS.map((other) => other.slug));

      expect(entry.related.length).toBeGreaterThan(0);
      for (const slug of entry.related) {
        expect(slugs.has(slug)).toBe(true);
        expect(slug).not.toBe(entry.slug);
      }
    },
  );

  it("none leaves an unclosed link or name mark in what a reader sees", () => {
    for (const entry of POSTS)
      for (const text of postTexts(entry))
        expect(plainText(text)).not.toMatch(/\]\(|\*\*|\[[^\]]*$/);
  });

  it("none names the engine vendor that must stay out of the product", () => {
    const vendor = Buffer.from("b3BlbmNvZGU=", "base64").toString();

    for (const entry of POSTS)
      expect(postTexts(entry).join(" ").toLowerCase()).not.toContain(vendor);
  });
});

describe("reading an article's data", () => {
  it("counts the words a reader sees, not the link addresses", () => {
    const words = (count: number) => Array(count).fill("Wort").join(" ");
    const entry = post({
      title: "",
      summary: "",
      intro: `${words(398)} [zwei Wörter](/ein/sehr/langer/pfad/der/nicht/zaehlt)`,
    });

    expect(readingMinutes(entry)).toBe(2);
  });

  it("never says zero minutes", () => {
    expect(readingMinutes(post({ intro: "Kurz." }))).toBe(1);
  });

  it("writes the day the German way", () => {
    expect(germanDate("2026-12-24")).toBe("24. Dezember 2026");
    expect(germanDate("2027-03-01")).toBe("1. März 2027");
  });

  it("lists the newest article first and keeps the written order within a day", () => {
    const order = postsNewestFirst();

    for (let index = 1; index < order.length; index++)
      expect(order[index - 1].date >= order[index].date).toBe(true);
    const sameDay = POSTS.filter((entry) => entry.date === POSTS[0].date);
    expect(order.filter((entry) => entry.date === POSTS[0].date)).toEqual(
      sameDay,
    );
  });
});

describe("the blog pages", () => {
  it("the index links every article with its title and summary", async () => {
    const { default: BlogIndexPage } =
      await import("../src/app/hilfe/blog/page");

    const html = renderToStaticMarkup(BlogIndexPage());

    for (const entry of POSTS) {
      expect(html).toContain(`href="/hilfe/blog/${entry.slug}"`);
      expect(html).toContain(entry.title);
    }
    expect(html).toContain('href="/hilfe"');
  });

  it.each(POSTS.map((entry) => [entry.slug, entry] as const))(
    "the page of %s shows its headings, its links and where to read on",
    async (_slug, entry) => {
      const { default: BlogPostPage } =
        await import("../src/app/hilfe/blog/[slug]/page");

      const html = renderToStaticMarkup(
        await BlogPostPage({ params: Promise.resolve({ slug: entry.slug }) }),
      );

      expect(html).toContain(`<h1>${entry.title}</h1>`);
      for (const section of entry.sections)
        expect(html).toContain(`<h2>${section.heading}</h2>`);
      for (const target of postLinks(entry))
        expect(html).toContain(`href="${target}"`);
      for (const slug of entry.related)
        expect(html).toContain(`href="/hilfe/blog/${slug}"`);
      expect(html).toContain(germanDate(entry.date));
      expect(html).not.toMatch(/\*\*|\]\(/);
    },
  );

  it("an article's structured data cannot close its script element", async () => {
    const { default: BlogPostPage } =
      await import("../src/app/hilfe/blog/[slug]/page");

    const html = renderToStaticMarkup(
      await BlogPostPage({
        params: Promise.resolve({ slug: POSTS[0].slug }),
      }),
    );
    const script =
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);

    expect(script).not.toBeNull();
    expect(script?.[1]).not.toContain("<");
    expect(JSON.parse(script?.[1] ?? "{}")).toMatchObject({
      "@type": "BlogPosting",
      headline: POSTS[0].title,
      datePublished: POSTS[0].date,
    });
  });

  it("an address without an article is the not-found page", async () => {
    const { default: BlogPostPage, dynamicParams } =
      await import("../src/app/hilfe/blog/[slug]/page");

    expect(dynamicParams).toBe(false);
    await expect(
      BlogPostPage({ params: Promise.resolve({ slug: "gibt-es-nicht" }) }),
    ).rejects.toThrow();
  });

  it("the help page shows the three newest articles and the way to all of them", async () => {
    const { default: HelpPage } = await import("../src/app/hilfe/page");

    const html = renderToStaticMarkup(HelpPage());

    for (const entry of postsNewestFirst().slice(0, 3))
      expect(html).toContain(`href="/hilfe/blog/${entry.slug}"`);
    expect(html).toContain('href="/hilfe/blog"');
  });
});
