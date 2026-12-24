import type { MetadataRoute } from "next";
import { POSTS } from "./hilfe/blog/posts";
import { absoluteUrl } from "./site-url";

const PATHS = [
  "/",
  "/preise",
  "/hilfe",
  "/status",
  "/docs/mcp",
  "/sicherheit",
  "/legal/unterauftragsverarbeiter",
  "/legal/toms",
  "/legal/avv",
  "/legal/impressum",
  "/legal/privacy",
  "/legal/terms",
  "/legal/cookies",
  "/kuendigen",
] as const;

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date("2026-11-30");
  const newestPost = POSTS.map((post) => post.date)
    .sort()
    .at(-1);
  const blog: MetadataRoute.Sitemap = [
    {
      url: absoluteUrl("/hilfe/blog"),
      lastModified: new Date(newestPost ?? "2026-12-24"),
      changeFrequency: "weekly",
      priority: 0.6,
    },
    ...POSTS.map((post) => ({
      url: absoluteUrl(`/hilfe/blog/${post.slug}`),
      lastModified: new Date(post.date),
      changeFrequency: "monthly" as const,
      priority: 0.5,
    })),
  ];
  const pages: MetadataRoute.Sitemap = PATHS.map((path) => ({
    url: absoluteUrl(path),
    lastModified,
    changeFrequency:
      path === "/" || path === "/status"
        ? "weekly"
        : path === "/preise" || path === "/hilfe"
          ? "monthly"
          : "yearly",
    priority:
      path === "/"
        ? 1
        : path === "/preise"
          ? 0.8
          : path === "/hilfe"
            ? 0.6
            : 0.2,
  }));
  return [...pages, ...blog];
}
