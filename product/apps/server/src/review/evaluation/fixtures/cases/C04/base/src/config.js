const DEFAULTS = { port: 8080, host: "127.0.0.1" };

/** Parses JSON configuration text and fills in defaults. */
export function readConfig(text) {
  return { ...DEFAULTS, ...JSON.parse(text) };
}

/** @deprecated Removed in version 2; use readConfig. */
export function loadConfig(text) {
  return readConfig(text);
}
