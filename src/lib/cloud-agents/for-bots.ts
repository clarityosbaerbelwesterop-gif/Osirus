// Cloud agents from a bot's side, without server imports: which messages are
// about one, what the bot's planner is told, and the words the bot writes
// when one it started is over.

type Turn = { role: "user" | "assistant"; content: string };

/** Whole words in any script: \b would stop at an umlaut. */
const word = (words: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, "iu");

const ANY = "\\p{L}*";

const NAMED = word(
  "cloud[- ]?agent(?:en|s)?|im hintergrund|über nacht|stundenlang|in the background|overnight",
);

/** Software work by the verb alone, whatever it is about. */
const CODES = word(
  `programmier${ANY}|implementier${ANY}|ref[ae]k?c?tor${ANY}|coden?|develop|implement`,
);

/** Something is to be made or changed. */
const MAKES = word(
  [
    `bau${ANY}`,
    `umbau${ANY}`,
    `erstell${ANY}`,
    `entwick${ANY}`,
    `beheb${ANY}`,
    `reparier${ANY}`,
    `korrigier${ANY}`,
    `migrier${ANY}`,
    `portier${ANY}`,
    `aktualisier${ANY}`,
    `überarbeit${ANY}`,
    `ergänz${ANY}`,
    `füg${ANY}`,
    `ersetz${ANY}`,
    `optimier${ANY}`,
    `richte${ANY}`,
    `einricht${ANY}`,
    `schreib${ANY}`,
    `mach${ANY}`,
    `öffne${ANY}`,
    `teste${ANY}`,
    `fix${ANY}`,
    "build|create|write|make|add|update|upgrade|migrate|port|repair|solve|open|test",
  ].join("|"),
);

/** What is made or changed is software. */
const SOFTWARE = word(
  [
    "repos?|repositor(?:y|ies|ys)",
    "pull[- ]?requests?|merge[- ]?requests?",
    "codebase|code-?basis|(?:quell)?code|logins?",
    "branch(?:es)?|commits?",
    `bugs?|bugfix${ANY}|programmfehler`,
    "features?",
    "backend|frontend|server",
    `(?:web-?)?apps?|(?:web)?anwendung(?:en)?|software|programm(?:e|en)?`,
    `web-?sites?|webseiten?|landing-?pages?|(?:online-?|web-?)?shops?|dashboards?`,
    `apis?|schnittstellen?|datenbank(?:en)?|migration(?:en|s)?`,
    `(?:unit-?)?tests?|testabdeckung|abhängigkeit(?:en)?|dependenc(?:y|ies)`,
    `plugins?|erweiterung(?:en)?|bibliothek(?:en)?|librar(?:y|ies)`,
    `spiele?|games?|prototyp${ANY}`,
  ].join("|"),
);

/** Work with a written or built result that takes a while. */
const LONG = word(
  [
    `recherchier${ANY}|vergleich${ANY}|analysier${ANY}|untersuch${ANY}|auswert${ANY}|werte|sammle|durchsuch${ANY}`,
    "research|compare|analy[sz]e|investigate|collect",
  ].join("|"),
);
const RESULT = word(
  [
    `berichts?|berichte|${ANY}bericht|dossier|studie|report`,
    `tabellen?|excel|csv|präsentation${ANY}|foliensatz|übersicht${ANY}`,
    `umfangreich${ANY}|umfassend${ANY}|ausführlich${ANY}|gründlich${ANY}`,
    "spreadsheet|table|presentation|comprehensive|extensive|thorough",
  ].join("|"),
);

/**
 * Whether a message may want a cloud agent. True costs one planning call,
 * which may still decline; false must not hide real work.
 */
export function cloudAgentWorthwhile(message: string) {
  return (
    NAMED.test(message) ||
    CODES.test(message) ||
    (MAKES.test(message) && SOFTWARE.test(message)) ||
    (LONG.test(message) && RESULT.test(message))
  );
}

export const CLOUD_AGENT_TOOL = {
  id: "cloud.agent",
  title: "Cloud Agent starten",
  summary:
    "An agent with its own computer that works on alone for minutes to hours and reports back in this chat: coding work in a repository, or long work on a computer.",
};

/** For the planner: when to propose the start, and how to fill it in. */
export const CLOUD_AGENT_GUIDANCE = [
  `"${CLOUD_AGENT_TOOL.title}" hands work to an agent with a computer of its own. Propose it when the person asks for coding work (build, change, fix, refactor or test software, open a pull request) or for long work that needs a computer (extensive research with a written result, working through many files). Asking for such work is enough; the person does not have to name a cloud agent.`,
  "Never propose it for a question, an explanation, a review of a few lines, a short text, a calculation, one small script or one single file: the bot does those itself.",
  "Its arguments are: goal (the whole task in the person's language; the agent does not see this chat, so put in what to do, what the result must be and every detail the person gave, and nothing they did not ask for), repository (owner/name, or the name the person used; only when the person named one), branch (only when the person named the branch to start from), withoutAsking (true only when the person said the agent need not ask again before the pull request).",
  "When the work belongs in an existing repository and the person did not say which, leave the call out: the bot asks. Something new needs no repository. One call for one task; never propose a start that this message only asks about or that already happened.",
].join("\n");

/**
 * The bot's last message asked whether, or how, to start a cloud agent. One
 * with a link to an agent is about a start that already happened.
 */
export function offeredCloudAgent(turns: readonly Turn[]) {
  const last = turns.at(-1);
  return (
    last?.role === "assistant" &&
    /cloud[- ]?agent/i.test(last.content) &&
    last.content.includes("?") &&
    !last.content.includes("/app/cloud/")
  );
}

/**
 * The person's message as the planner reads it. An answer to the bot's offer
 * ("Ja, im Shop") says little by itself, so their own messages before it come
 * along. Never the bot's: it may repeat what a page or a mail said, and the
 * planner acts on the person's words only.
 */
export function planningMessage(turns: readonly Turn[], message: string) {
  if (!offeredCloudAgent(turns)) return message;
  const before = turns
    .filter((turn) => turn.role === "user")
    .slice(-3)
    .map((turn) => `- ${turn.content.replace(/\s+/g, " ").slice(0, 1_000)}`);
  return [
    `Die Person antwortet auf die Frage, ob ein Cloud Agent das übernehmen soll: ${message}`,
    ...(before.length ? ["", "Davor hat sie geschrieben:", ...before] : []),
  ].join("\n");
}

const ENDED = {
  completed: "ist fertig",
  failed: "hat es nicht geschafft",
  cancelled: "wurde beendet",
} as const;

/** Text of others inside our Markdown: shown as it is, never as markup. */
const asText = (value: string) => value.replace(/[\\`*_~[\]<>]/g, "\\$&");

/** What the bot writes into its room when an agent it started is over. */
export function endedMessage(agent: {
  id: string;
  title: string;
  status: keyof typeof ENDED;
  /** What came of it, in one or two sentences (outcome.ts). */
  outcome: string;
}) {
  return [
    `Der Cloud Agent „${asText(agent.title)}“ ${ENDED[agent.status]}. ${asText(agent.outcome)}`,
    `[Zum Cloud Agent](/app/cloud/${agent.id})`,
  ].join("\n\n");
}

/**
 * Such a message as a turn of its own in the chat, like a routine's: the
 * question it answers, so the conversation still reads as question and answer.
 */
export function endedTurn(metadata: unknown) {
  const title = (metadata as { title?: unknown } | null | undefined)?.title;
  return typeof title === "string"
    ? {
        name: "Cloud Agent",
        question: `Was ist aus dem Cloud Agent „${title.slice(0, 200)}“ geworden?`,
      }
    : null;
}
