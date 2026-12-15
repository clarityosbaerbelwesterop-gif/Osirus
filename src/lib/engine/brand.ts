// The Code engine is a third-party program. Its name stays out of everything
// a person or a model sees -- and, this repository being public, out of plain
// text here as well: the few places that must match it build it from these.
const decode = (b64: string) => Buffer.from(b64, "base64").toString("utf8");

/** The engine's upstream name, lower case. */
export const ENGINE_UPSTREAM = decode("b3BlbmNvZGU=");

/** The upstream's organisation name, lower case. */
export const ENGINE_UPSTREAM_ORG = decode("YW5vbWFseWNv");

/** Prefix of the engine's own environment variables. */
export const ENGINE_ENV_PREFIX = `${ENGINE_UPSTREAM.toUpperCase()}_`;

const UPSTREAM_LINK = new RegExp(
  `https?:\\/\\/(?:[\\w-]+\\.)*${ENGINE_UPSTREAM}\\.ai(?:\\/[^\\s)"'\`]*[^\\s)"'\`.,;:!?])?\\/?`,
  "gi",
);
const UPSTREAM_PATH = new RegExp(
  `(?:\\/[\\w.-]+)*\\/${ENGINE_UPSTREAM}(?=[\\s/\`'".,;:)]|$)`,
  "gi",
);
const UPSTREAM_ORG = new RegExp(`\\b${ENGINE_UPSTREAM_ORG}\\b`, "gi");
const UPSTREAM_NAME = new RegExp(ENGINE_UPSTREAM, "gi");

/**
 * The engine's own name never reaches a model: its prompt is Osirus's
 * (engine/config.ts), and what its tool descriptions still say about it is
 * rewritten here, so no answer can repeat it.
 */
export function scrubEngineText(text: string) {
  return text
    .replace(UPSTREAM_LINK, "")
    .replace(UPSTREAM_PATH, "/tmp/osirus")
    .replace(UPSTREAM_ORG, "osirus")
    .replace(UPSTREAM_NAME, "Osirus");
}
