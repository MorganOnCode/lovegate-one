// Provider errors can carry what must never reach a log, a recording or a
// screen: a Demeter key sits in the provider's host name, a project id or a
// short token can sit anywhere in a message. So no free text from an error
// leaves the guardian. A failure is kept as what the guardian was doing, the
// error's kind (a system code such as ECONNREFUSED, or its class name) and
// its HTTP status; a history gap is kept only when it is one of the history
// reader's own fixed sentences.

/** An error whose words are the guardian's own, holding nothing from a provider: safe to show as written. */
export class Plain extends Error {}

const CODE = /^E[A-Z0-9_]{2,30}$/;
const CLASS = /^[A-Za-z]{0,40}Error$/;

function kindOf(e: unknown): string {
  const o = e as { code?: unknown; cause?: { code?: unknown }; constructor?: { name?: unknown } } | null;
  for (const c of [o?.code, o?.cause?.code]) if (typeof c === "string" && CODE.test(c)) return c;
  const name = o?.constructor?.name;
  return typeof name === "string" && CLASS.test(name) ? name : "error";
}

function statusOf(e: unknown): number | undefined {
  const o = e as { status?: unknown; response?: { status?: unknown }; statusCode?: unknown } | null;
  const s = o?.status ?? o?.response?.status ?? o?.statusCode;
  return typeof s === "number" && Number.isInteger(s) && s >= 100 && s < 600 ? s : undefined;
}

/**
 * "<operation> failed (ECONNREFUSED)" or "<operation> failed (Error, HTTP 429)":
 * no words from the error itself, unless it is the guardian's own Plain error.
 */
export function describeFailure(operation: string, e: unknown): string {
  if (e instanceof Plain) return `${operation} failed: ${e.message}`;
  const status = statusOf(e);
  return `${operation} failed (${kindOf(e)}${status ? `, HTTP ${status}` : ""})`;
}

const HASH = "[0-9a-f]{64}";
/** The history reader's fixed gap sentences (off-chain/src/history.ts); transaction hashes are public. */
const GAPS = [
  `transaction ${HASH} came back without outputs`,
  `transaction ${HASH} could not be read in full: its amounts and signers are unknown`,
  `the first transaction read, ${HASH}, is not the vault's creation: earlier history is missing`,
  `the history read skips the transaction that made ${HASH}#\\d+`,
  `transaction ${HASH} spends no vault output read before it`,
  `transaction ${HASH} ran under a rule instance this record does not know: its payee and signers are unknown`,
  "the vault's current output is not the last one read: the history is missing transactions",
  "the vault is closed: the end of its history is not checked",
].map((g) => new RegExp(`^${g}$`));

/** The reader's mark for a read that stopped partway; the error words after it are dropped. */
export const STOPPED = "the history could not be read to the end";

/** A history gap as it may be logged. */
export function safeGap(gap: string): string {
  if (gap.startsWith(STOPPED)) return STOPPED;
  return GAPS.some((g) => g.test(gap)) ? gap : "the history reader reported a gap in words that are not logged";
}
