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
