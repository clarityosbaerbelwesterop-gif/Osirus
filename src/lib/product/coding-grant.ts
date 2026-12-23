import { isPlaceholderModelId } from "@/config/recommendations";
import { catalogModel, isRetiredProductModel } from "@/lib/models/catalog";
import { DEMO_REPOSITORY } from "../coding/demo-project";
import { parseEffort, type EffortId } from "./surfaces";

// What a stored run says about its repository. Apart from surfaces.ts,
// which the pages load: the model catalog this needs has no business in the
// browser (30 KB of script, and the names of the services behind it).

/** A catalog id the product may store. Retired names and placeholders are not. */
export function parseProductModel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  if (!id || isRetiredProductModel(id) || isPlaceholderModelId(id)) return null;
  return catalogModel(id)?.online ? id : null;
}

export type CodingGrantTarget = {
  repository: string;
  branch: string;
  effort: EffortId;
  /** True only when the person chose the level. A suggestion is not a choice. */
  effortChosen: boolean;
  /** Catalog id when one was stored. Absent for older rows and for runs without a pin. */
  model: string | null;
};

/**
 * The coding grant rides only on a run whose surface is coding and whose
 * selection names a repository and a branch. Any other input, including an
 * agent or chat run, is not allowed to read that grant.
 */
export function codingGrantFromRunInput(
  input: unknown,
): CodingGrantTarget | null {
  if (!input || typeof input !== "object") return null;
  const row = input as { surface?: unknown; coding?: unknown };
  if (row.surface !== "coding" || !row.coding || typeof row.coding !== "object")
    return null;
  const coding = row.coding as Record<string, unknown>;
  const repository =
    typeof coding.repository === "string" ? coding.repository : "";
  const branch = typeof coding.branch === "string" ? coding.branch : "";
  const effort = parseEffort(coding.effort);
  if (!/^https:\/\/github\.com\/[^/]+\/[^/]+$/.test(repository)) return null;
  if (!branch || branch.startsWith("-") || branch.includes("..")) return null;
  if (!effort) return null;
  return {
    repository,
    branch,
    effort,
    model: parseProductModel(coding.model),
    effortChosen: coding.effortChosen === true,
  };
}

/**
 * A Code run on the demo project (coding/demo-project.ts): no GitHub, no
 * grant. Never a CodingGrantTarget, so no GitHub token or tool is ever
 * reached for it; the coding arm builds the repository from the demo files.
 */
export function codingDemoFromRunInput(
  input: unknown,
): CodingGrantTarget | null {
  if (!input || typeof input !== "object") return null;
  const row = input as { surface?: unknown; coding?: unknown };
  if (row.surface !== "coding" || !row.coding || typeof row.coding !== "object")
    return null;
  const coding = row.coding as Record<string, unknown>;
  if (coding.repository !== DEMO_REPOSITORY) return null;
  const effort = parseEffort(coding.effort);
  if (!effort) return null;
  return {
    repository: DEMO_REPOSITORY,
    branch: "main",
    effort,
    model: parseProductModel(coding.model),
    effortChosen: coding.effortChosen === true,
  };
}
