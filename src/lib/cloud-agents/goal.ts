import { DEMO_LABEL, DEMO_REPOSITORY } from "../coding/demo-project";

// The words of a goal: its title, what the run is given, and the person's
// own text again out of what the run was given.

const TITLE_CHARS = 80;

/** A title from the goal: its first line, cut at a word. */
export function titleFromGoal(goal: string) {
  const line =
    goal
      .split("\n")
      .map((item) =>
        item
          .replace(/^[\s#>*\-–•\d.)]+/, "")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .find((item) => /[\p{L}\p{N}]/u.test(item)) ?? "";
  if (!line) return "Cloud Agent";
  if (line.length <= TITLE_CHARS) return line.replace(/[.:;,]+$/, "") || line;
  const cut = line.slice(0, TITLE_CHARS);
  const word = cut.lastIndexOf(" ");
  return `${cut.slice(0, word > TITLE_CHARS / 2 ? word : TITLE_CHARS).trimEnd()}…`;
}

export type WorkPlace = {
  kind: "code" | "task";
  repository: string | null;
  branch: string | null;
};

const shownRepository = (repository: string) =>
  repository === DEMO_REPOSITORY ? DEMO_LABEL : repository;

/**
 * What the run is given: the text, and below it where to work, in the lines
 * the Code page writes. A task that named a public repository names it again
 * in a later message, so the computer has it again.
 */
export function runObjective(text: string, place: WorkPlace) {
  if (place.kind === "code" && place.repository && place.branch)
    return [text, shownRepository(place.repository), place.branch].join("\n");
  if (place.repository && !text.includes(place.repository))
    return [text, place.repository].join("\n");
  return text;
}

/** The person's own text out of a message, without the lines added above. */
export function ownText(
  content: string,
  place: Pick<WorkPlace, "kind" | "repository">,
) {
  if (!place.repository) return content;
  const lines = content.split("\n");
  const added = shownRepository(place.repository);
  if (place.kind === "code" && lines.length > 2 && lines.at(-2) === added)
    return lines.slice(0, -2).join("\n").trimEnd();
  if (place.kind === "task" && lines.length > 1 && lines.at(-1) === added)
    return lines.slice(0, -1).join("\n").trimEnd();
  return content;
}
