// Provider errors can carry what must never reach a log or a screen: a
// Demeter key sits in the provider's host name, a Blockfrost project id in a
// header echo. An error is kept as its kind and HTTP status, with every host
// name, address and long token replaced, so people can still tell a refused
// key from a rate limit from a network failure.

/** A host name: dotted labels ending in a letters-only top-level label. */
const HOST = /\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\b/gi;
const URL_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi;
/**
 * A long token that is not plain hex: hex is a transaction hash or a script
 * hash, which are public and which a person needs to find the failure.
 */
const TOKEN = /\b(?=[A-Za-z0-9_-]*[g-zG-Z_-])[A-Za-z0-9_-]{24,}\b/g;
const MAX = 300;

export function redact(text: string): string {
  const out = text.replace(URL_TEXT, "<provider address>").replace(HOST, "<provider host>").replace(TOKEN, "<redacted>");
  return out.length > MAX ? `${out.slice(0, MAX)}…` : out;
}

/** The HTTP status an error carries, when the library put one on it. */
function statusOf(e: unknown): number | undefined {
  const o = e as { status?: unknown; response?: { status?: unknown }; statusCode?: unknown } | null;
  const s = o?.status ?? o?.response?.status ?? o?.statusCode;
  return typeof s === "number" && s >= 100 && s < 600 ? s : undefined;
}

/** "<operation> failed (HTTP 429): <redacted message>" for one vault's read. */
export function describeFailure(operation: string, e: unknown): string {
  const status = statusOf(e);
  const message = redact(e instanceof Error ? e.message : String(e));
  return `${operation} failed${status ? ` (HTTP ${status})` : ""}: ${message}`;
}
