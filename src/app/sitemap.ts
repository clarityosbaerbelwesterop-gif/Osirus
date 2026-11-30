import type { MetadataRoute } from "next";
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
  "/legal/eula",
  "/legal/cookies",
  "/kuendigen",
] as const;

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date("2026-11-30");
  return PATHS.map((path) => ({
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
}
