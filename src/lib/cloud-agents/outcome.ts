import { isRunReport } from "../coding/run-report";
import { counted } from "../ui/labels";

// How a cloud agent's run ended, in one or two sentences: for the inbox, and
// for the bot that asked for it. Built from what the run stored; no model
// writes it.

const SUMMARY_CHARS = 280;

/** Markdown as plain words; code, tables, headings and pictures are left out. */
function plainText(markdown: string) {
  return markdown
    .replace(/```[\s\S]*?(```|$)/g, "\n")
    .replace(/<[^>\n]{1,200}>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .split("\n")
    .filter((line) => !/^\s*(#{1,6}\s|\||[-*_]{3,}\s*$)/.test(line))
    .map((line) =>
      line
        .replace(/^\s*(?:[-*+>]|\d+[.)])\s+/, "")
        .replace(/[*_`~]{1,3}(?=\S)|(?<=\S)[*_`~]{1,3}/g, "")
        .trim(),
    )
    .join("\n");
}

/** The first one or two sentences of an answer, or null when it has none. */
export function firstSentences(markdown: string, max = SUMMARY_CHARS) {
  const lines = plainText(markdown)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => /\p{L}{2}/u.test(line));
  const sentences = lines.flatMap((line) =>
    line.split(/(?<=[.!?])\s+(?=[\p{Lu}\d„"(])/u),
  );
  const first = sentences[0];
  if (!first) return null;
  if (first.length > max) {
    const cut = first.slice(0, max - 1);
    const word = cut.lastIndexOf(" ");
    return `${cut.slice(0, word > max / 2 ? word : undefined).trimEnd()}…`;
  }
  const second = sentences[1];
  return second && first.length + second.length + 1 <= max
    ? `${first} ${second}`
    : first;
}

/** What the agent said at the end; the run's own report is not its answer. */
export function answerText(answers: string[]) {
  const answer = answers.filter((text) => !isRunReport(text)).at(-1);
  return answer ? firstSentences(answer) : null;
}

export type EndedRun = {
  status: "completed" | "failed" | "cancelled";
  /** The run's messages of the agent, oldest first. */
  answers: string[];
  /** Why it failed, in the person's words. */
  failure: string | null;
  /** Nobody decided its approval, or it stayed paused too long. */
  abandoned: string | null;
  pullRequest: string | null;
  files: number;
};

/** What came of it, in one or two sentences. */
export function outcomeText(run: EndedRun): string {
  if (run.status === "cancelled") return run.abandoned ?? "Er wurde gestoppt.";
  if (run.status === "failed")
    return (
      run.failure ??
      "Er hat angehalten, bevor er fertig war. Du kannst ihn noch einmal starten."
    );
  const left = [
    run.pullRequest ? "Der Pull Request liegt bereit." : "",
    !run.pullRequest && run.files
      ? `${counted(run.files, "Datei liegt", "Dateien liegen")} bereit.`
      : "",
  ].join("");
  return (
    [answerText(run.answers), left].filter(Boolean).join(" ") ||
    "Die Aufgabe ist erledigt."
  );
}

const FILE_NAME =
  /(?<![\p{L}\p{N}@/._-])[\p{L}\p{N}_][\p{L}\p{N}_./-]*\.(?:csv|tsv|xlsx?|json|md|txt|pdf|docx?|pptx?|html?|css|js|ts|py|sh|sql|xml|ya?ml|ipynb|svg|png|jpe?g|gif|webp|zip)(?![\p{L}\p{N}])/giu;

/** The files a text names; an address on the web names none. */
export function namedFiles(text: string): string[] {
  const plain = text.replace(/\b(?:https?:\/\/|www\.)\S+/gi, " ");
  return [...new Set(plain.match(FILE_NAME) ?? [])];
}
