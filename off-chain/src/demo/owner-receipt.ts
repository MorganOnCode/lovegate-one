// What the live demo's owner signer tells the page about a command it ran
// (see owner-signer.ts). Browser-safe: the console reads a failed job's
// receipt with stoppedBeforeSigning.

import { FLEET_CHANGED_EXIT, PRE_SIGN_EXIT } from "../agent.js";

const BEFORE_SIGNING = "refused before signing";

/**
 * What the page may see of one CLI output line: a confirmed step with its
 * transaction hash, or the wait before a Settings change applies. Any other
 * line is dropped, so text the CLI did not mean as a receipt never leaves
 * this process.
 */
export function receiptOf(line: string): string | null {
  const stage = /^\s*stage: (built|signed|sent|confirmed)(?: ([0-9a-f]{64}))?$/.exec(line);
  if (stage) return `stage: ${stage[1]}${stage[2] ? ` ${stage[2]}` : ""}`;
  const step = /^\s*(fleet (?:un)?frozen \((?:propose|apply)\)|owner co-signed refill|vault [A-Za-z0-9_-]+ (?:limits changed|deposit of \d+ ADA))(?: [0-9a-f]{64})?: ([0-9a-f]{64})$/.exec(line);
  if (step) return `${step[1]}: ${step[2]}`;
  const wait = /waiting until (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) to apply/.exec(line);
  if (wait) return `waiting until ${wait[1]} to apply`;
  return null;
}

/** A receipt line of a step that went on chain: its signature was used. */
const CONFIRMED = /^(fleet (un)?frozen \((propose|apply)\)|owner co-signed refill|vault [A-Za-z0-9_-]+ (limits changed|deposit of \d+ ADA)): [0-9a-f]{64}$|^stage: confirmed [0-9a-f]{64}$/;

/**
 * A failed command's cause in a few fixed words, from its output `lines` and
 * its exit `code`. A refusal before signing is named only from the CLI's exit
 * codes for one: `cosign`'s (PRE_SIGN_EXIT), and any command's fleet check
 * (FLEET_CHANGED_EXIT), and only when no step confirmed; anything else may have stopped after a submit, so the operator is
 * sent to read the chain, not to try again. A missing queue file is not one
 * of them: `cosign` removes the file after its transaction confirms, so its
 * absence says nothing about when it went.
 */
export function failureOf(action: string, lines: string[], code: number | undefined): string {
  const text = lines.join("\n");
  const unknown = /^outcome unknown: ([0-9a-f]{64})$/m.exec(text) ?? /could not confirm transaction ([0-9a-f]{64}); its outcome is unknown/.exec(text);
  if (unknown) return `it submitted transaction ${unknown[1]}, but the provider was over its limit and the chain does not show it yet: outcome unknown, so check that hash before acting again`;
  const signedNothing = action === "cosign" && !lines.some((l) => CONFIRMED.test(receiptOf(l) ?? ""));
  if (signedNothing && code === PRE_SIGN_EXIT.mismatch) return `${BEFORE_SIGNING}: the request does not match its transaction or has expired`;
  if (signedNothing && code === PRE_SIGN_EXIT.notARequest) return `${BEFORE_SIGNING}: that is not a co-sign request id`;
  // The fleet is checked as each command starts, before it signs anything.
  if (code === FLEET_CHANGED_EXIT && !lines.some((l) => CONFIRMED.test(receiptOf(l) ?? ""))) {
    return `${BEFORE_SIGNING}: the deployment record no longer holds the fleet or vault the page showed; refresh the page`;
  }
  return "it stopped, and a transaction may already be submitted: refresh and check the fleet, the queue and the vault on chain before acting again";
}

/**
 * Whether a failed job's receipt says it stopped before anything was
 * signed, so nothing was sent: its last line is such a refusal and no line
 * before it is a confirmed step. Any other failure may follow a submit.
 */
export function stoppedBeforeSigning(log: string[]): boolean {
  return (log.at(-1) ?? "").startsWith(`failed: ${BEFORE_SIGNING}:`) && !log.slice(0, -1).some((l) => CONFIRMED.test(l));
}

/**
 * Whether a job's receipt shows every transaction its command needed on
 * chain, so a failure after it was only the bookkeeping and its outcome is
 * known: a freeze or unfreeze's applied change (its proposal alone is half
 * of it), or, for any other command, each transaction it named confirmed.
 */
export function confirmedThrough(action: string, log: string[]): boolean {
  if (action === "freeze" || action === "unfreeze") return log.some((l) => /^fleet (un)?frozen \(apply\): [0-9a-f]{64}$/.test(l));
  const confirmed = new Map<string, boolean>();
  for (const l of log) {
    const stage = /^stage: (built|signed|sent|confirmed) ([0-9a-f]{64})$/.exec(l);
    const step = stage ? null : /^.+: ([0-9a-f]{64})$/.exec(l);
    const hash = stage?.[2] ?? step?.[1];
    if (!hash) continue;
    confirmed.set(hash, (confirmed.get(hash) ?? false) || (step !== null && CONFIRMED.test(l)) || stage?.[1] === "confirmed");
  }
  return confirmed.size > 0 && [...confirmed.values()].every(Boolean);
}
